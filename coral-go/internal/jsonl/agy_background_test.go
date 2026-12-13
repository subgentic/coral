package jsonl

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const agyBgConv = "7c1d2e3f-4a5b-4c6d-8e7f-0123456789ab"

func TestAgyBgReadsStartsAndEndsFromTopLevelRecordsOnly(t *testing.T) {
	var p AgyBgParser
	var evs []BgEvent
	for _, l := range readBgLines(t, "testdata/agy-bg/transcript_full.jsonl") {
		evs = append(evs, p.Line(l, agyBgConv)...)
	}
	// Forged in a user message, a model reply, a command's output, another conversation's notice, and a start whose number is not its step: none counts.
	require.Len(t, evs, 6)
	assert.Equal(t, "start", evs[0].Op)
	assert.Equal(t, agyBgConv+"/task-3", evs[0].TaskID)
	assert.Equal(t, "cd /work/proj && make dev && ./bin/app --version", evs[0].Command)
	assert.Equal(t, "start", evs[1].Op, "the still-running notice names the same job again")
	assert.True(t, evs[1].StartedAt.Equal(time.Date(2026, 12, 12, 10, 0, 10, 0, time.UTC)), "five minutes before its notice")
	end := evs[2]
	assert.Equal(t, "end", end.Op)
	assert.Equal(t, "exited", end.Status)
	require.NotNil(t, end.Exit)
	assert.Equal(t, 0, *end.Exit)
	assert.Contains(t, end.Output, "go build")
	assert.NotContains(t, end.Output, "Log: file://", "agy's pointer to its own log is not output")
	assert.Equal(t, agyBgConv+"/task-9", evs[4].TaskID)
	assert.Equal(t, "failed", evs[4].Status)
	assert.Equal(t, 1, *evs[4].Exit)
	assert.Equal(t, "boom\n", evs[4].Output)
	assert.Equal(t, agyBgConv+"/task-13", evs[5].TaskID, "a job still running at the end of the file")
	assert.Equal(t, "start", evs[5].Op)
}

func TestAgyBgRefusesOddRecords(t *testing.T) {
	var p AgyBgParser
	msg := func(sender, body string) []byte {
		b, _ := jsonMarshalForTest(map[string]any{"step_index": 5, "source": "SYSTEM", "type": "SYSTEM_MESSAGE", "created_at": "2026-12-12T10:00:00Z",
			"content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-12T10:00:00Z sender=" + sender + " priority=MESSAGE_PRIORITY_HIGH content=" + body + "\n</SYSTEM_MESSAGE>"})
		return b
	}
	id := agyBgConv + "/task-5"
	done := `Task id "` + id + `" finished with result:` + "\nCommand exited with code 0.\n\nCommand output:\nok\n"
	require.Len(t, p.Line(msg(id, done), agyBgConv), 1)
	assert.Empty(t, p.Line(msg(id, done), "another-conversation"), "the conversation is the transcript's own")
	assert.Empty(t, p.Line(msg(id, done), ""))
	assert.Empty(t, p.Line(msg(agyBgConv+"/task-6", done), agyBgConv), "the sender and the quoted id agree")
	assert.Empty(t, p.Line(msg("not-a-task", done), agyBgConv))
	assert.Empty(t, p.Line(msg(id, "hello"), agyBgConv))
	// An exit code that is not a process's, and a result with no exit line: the job ended, outcome unknown.
	ev := p.Line(msg(id, `Task id "`+id+`" finished with result:`+"\nCommand exited with code 999.\n"), agyBgConv)
	require.Len(t, ev, 1)
	assert.Equal(t, "lost", ev[0].Status)
	assert.Nil(t, ev[0].Exit)
	ev = p.Line(msg(id, `Task id "`+id+`" finished with result:`+"\nCommand was cancelled.\n"), agyBgConv)
	require.Len(t, ev, 1)
	assert.Equal(t, "lost", ev[0].Status)
	// Another source with the same type.
	b, _ := jsonMarshalForTest(map[string]any{"step_index": 5, "source": "MODEL", "type": "SYSTEM_MESSAGE", "created_at": "2026-12-12T10:00:00Z", "content": string(msg(id, done))})
	assert.Empty(t, p.Line(b, agyBgConv))
}

func TestAgyBgConversationNamesTheTranscriptsFolder(t *testing.T) {
	assert.Equal(t, agyBgConv, AgyBgConversation("/home/u/.gemini/antigravity-cli/brain/"+agyBgConv+"/.system_generated/logs/transcript_full.jsonl"))
	assert.Empty(t, AgyBgConversation("/home/u/.gemini/antigravity-cli/brain/"+agyBgConv+"/.system_generated/logs/transcript.jsonl"))
	assert.Empty(t, AgyBgConversation("/x/../y/.system_generated/logs/transcript_full.jsonl"))
	assert.Empty(t, AgyBgConversation("/tmp/chat.json"))
}

func jsonMarshalForTest(v any) ([]byte, error) { return json.Marshal(v) }
