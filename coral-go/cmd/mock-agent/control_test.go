package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const controlSession = "11111111-2222-4333-8444-555555555555"

func TestControlFolderNeedsATempFolderAndASessionID(t *testing.T) {
	if dir, err := controlFolder("", controlSession); dir != "" || err != nil {
		t.Fatalf("unset: %q %v", dir, err)
	}
	root := t.TempDir()
	if dir, err := controlFolder(root, controlSession); err != nil || dir != filepath.Join(root, controlSession) {
		t.Fatalf("temp folder: %q %v", dir, err)
	}
	for _, bad := range []struct{ root, id string }{{"relative/ctl", controlSession}, {string(filepath.Separator) + "srv", controlSession}, {root, "../x"}} {
		if dir, err := controlFolder(bad.root, bad.id); dir != "" || err == nil {
			t.Errorf("%v: want it refused, got %q %v", bad, dir, err)
		}
	}
}

func TestControlCommandsWriteTheTranscriptAndAnswerWithTheID(t *testing.T) {
	t.Setenv("CLAUDE_PROJECTS_DIR", t.TempDir())
	tr := newTranscript(controlSession, "")
	dir := t.TempDir()
	send := func(name, body string) controlReply {
		t.Helper()
		writeAtomic(filepath.Join(dir, name+".json"), body)
		serveControl(dir, tr)
		out, err := os.ReadFile(filepath.Join(dir, name+".done"))
		if err != nil {
			t.Fatalf("%s: no reply: %v", name, err)
		}
		if _, err := os.Stat(filepath.Join(dir, name+".json")); !os.IsNotExist(err) {
			t.Fatalf("%s: the command is still there and would run again", name)
		}
		var r controlReply
		if err := json.Unmarshal(out, &r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	said := send("1", `{"verb":"say","text":"**hello** from control"}`)
	user := send("2", `{"verb":"user","text":"and a person"}`)
	tool := send("3", `{"verb":"tool","command":"go test ./...","output":"ok x","is_error":true}`)
	if said.ID == "" || user.ID == "" || !strings.HasPrefix(tool.ID, "toolu_mock") || said.Error+user.Error+tool.Error != "" {
		t.Fatalf("replies: %+v %+v %+v", said, user, tool)
	}
	text, err := os.ReadFile(tr.path)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{said.ID, "**hello** from control", user.ID, "and a person", tool.ID, "go test ./...", `"is_error":true`, "turn_duration"} {
		if !strings.Contains(string(text), want) {
			t.Errorf("the transcript has no %q", want)
		}
	}
	for name, body := range map[string]string{"4": `{"verb":"dance"}`, "5": `not json`, "6": `{"verb":"say"}`, "7": `{"verb":"ask","kind":"nope"}`} {
		if r := send(name, body); r.Error == "" {
			t.Errorf("%s: want an error, got %+v", body, r)
		}
	}
}

func TestControlBusyAndAskTypeTheControlLines(t *testing.T) {
	var typed []string
	box := &inputBox{session: "s1"}
	access := func(fn func(*inputBox, func(string))) { fn(box, func(s string) { typed = append(typed, s) }) }
	boxAccess.Store(&access)
	t.Cleanup(func() { boxAccess.Store(nil) })
	if _, err := runControl(controlCommand{Verb: "busy", Seconds: 5}, nil); err != nil {
		t.Fatal(err)
	}
	q, err := runControl(controlCommand{Verb: "ask", Kind: "question"}, nil)
	if err != nil || q != "toolu_mock_q_s1" {
		t.Fatalf("question: %q %v", q, err)
	}
	p, err := runControl(controlCommand{Verb: "ask", Kind: "permission"}, nil)
	if err != nil || p != "toolu_mock_s1" {
		t.Fatalf("permission: %q %v", p, err)
	}
	if want := "MOCK_BUSY 5,MOCK_ASK_QUESTION,MOCK_ASK_PERMISSION"; strings.Join(typed, ",") != want {
		t.Fatalf("typed %q, want %q", typed, want)
	}
}

func TestControlUploadRunsTheAgentsOwnToolAndReturnsTheLink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in tool is a shell script")
	}
	dir := t.TempDir()
	link := "coral://artifacts/" + strings.Repeat("ab", 32)
	script := "#!/bin/sh\necho \"uploaded $3: " + link + "\"\n"
	if err := os.WriteFile(filepath.Join(dir, "coral-agent"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	file := filepath.Join(dir, "x.png")
	if err := os.WriteFile(file, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := runControl(controlCommand{Verb: "upload", File: file}, nil)
	if err != nil || got != link {
		t.Fatalf("upload = %q, %v; want %q", got, err, link)
	}
	for _, bad := range []string{"", "relative.png", filepath.Join(dir, "missing.png"), dir} {
		if _, err := runControl(controlCommand{Verb: "upload", File: bad}, nil); err == nil {
			t.Errorf("upload of %q was accepted", bad)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "coral-agent"), []byte("#!/bin/sh\necho nothing useful\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := runControl(controlCommand{Verb: "upload", File: file}, nil); err == nil || !strings.Contains(err.Error(), "upload failed") {
		t.Errorf("a tool that prints no link must fail the upload, got %v", err)
	}
}
