package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihelp"
)

const templateUsage = `Usage: coral-board template add <name> --member 'NAME[:TYPE[:MODEL]]' [--member ...] [--prompt TEXT | --prompt-file FILE] | --agents-file FILE
       coral-board template list
       coral-board template show <name>
       coral-board template remove <name>

Team templates your board's Orchestrator makes (a playbook's team.template can name one). They are NOT the Operator's saved templates:
  - a member has a name, agent type (default claude), model, prompt and knowledge only: no permissions, tools, hooks or flags, so every member starts with the limits of whoever launches it
  - the Operator approves a template once (Playbooks page or New team) before it starts any team; editing it takes the approval back
  - the name must be unique on this computer and cannot be a built-in or an Operator template's name
  --member NAME[:TYPE[:MODEL]]   a member (repeatable); --prompt/--prompt-file give each one its prompt
  --agents-file FILE             all members as JSON: [{"name":"Orchestrator","agent_type":"claude","prompt":"..."}]
Example: coral-board template add pagerduty-solo --member Orchestrator --prompt-file solo.md`

type templateMember struct {
	Name      string `json:"name"`
	AgentType string `json:"agent_type"`
	Model     string `json:"model,omitempty"`
	Prompt    string `json:"prompt,omitempty"`
	Knowledge string `json:"knowledge,omitempty"`
}

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

// cmdTemplate is coral-board template: an Orchestrator's team templates (task #26535).
func cmdTemplate(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, templateUsage)
		os.Exit(2)
	}
	st := loadState()
	if st == nil {
		fmt.Fprintln(os.Stderr, "Not subscribed to any board.")
		clierr.Exit1()
	}
	base := "/" + url.PathEscape(st.Project) + "/team-templates"
	switch args[0] {
	case "add":
		templateAdd(base, args[1:])
	case "list":
		data, status, err := apiCallRaw("GET", base, nil)
		if err != nil || status != http.StatusOK {
			fmt.Fprintln(os.Stderr, "Could not list the templates: "+clierr.Describe(err, status, data))
			clierr.Exit1()
		}
		var res struct {
			Templates []templateView `json:"templates"`
		}
		_ = json.Unmarshal(data, &res)
		if len(res.Templates) == 0 {
			fmt.Println("No agent-made templates on this board.")
		}
		for _, t := range res.Templates {
			fmt.Println(t.line())
		}
	case "show":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, templateUsage)
			os.Exit(2)
		}
		data, status, err := apiCallRaw("GET", base, nil)
		if err != nil || status != http.StatusOK {
			fmt.Fprintln(os.Stderr, "Could not read the templates: "+clierr.Describe(err, status, data))
			clierr.Exit1()
		}
		var res struct {
			Templates []templateView `json:"templates"`
		}
		_ = json.Unmarshal(data, &res)
		for _, t := range res.Templates {
			if strings.EqualFold(t.Name, args[1]) || strings.EqualFold(t.Slug, args[1]) {
				fmt.Println(t.line())
				for _, m := range t.Agents {
					fmt.Printf("  %s (%s%s)\n", m.Name, m.AgentType, modelSuffix(m.Model))
				}
				return
			}
		}
		fmt.Fprintf(os.Stderr, "This board has no agent-made template %q.\n", args[1])
		clierr.Exit1()
	case "remove":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, templateUsage)
			os.Exit(2)
		}
		data, status, err := apiCallRaw("DELETE", base+"/"+url.PathEscape(args[1]), nil)
		if err != nil || status != http.StatusOK {
			fmt.Fprintln(os.Stderr, "Could not remove the template: "+clierr.Describe(err, status, data))
			clierr.Exit1()
		}
		fmt.Printf("Removed template %s\n", args[1])
	default:
		fmt.Fprintln(os.Stderr, templateUsage)
		os.Exit(2)
	}
}

type templateView struct {
	Slug      string           `json:"slug"`
	Name      string           `json:"name"`
	CreatedBy string           `json:"created_by"`
	Approved  bool             `json:"approved"`
	Agents    []templateMember `json:"agents"`
}

func (t templateView) line() string {
	state := "waiting for the Operator's approval"
	if t.Approved {
		state = "approved"
	}
	return fmt.Sprintf("%s: %d member(s), made by %s, %s", t.Name, len(t.Agents), t.CreatedBy, state)
}

func modelSuffix(m string) string {
	if m == "" {
		return ""
	}
	return ", " + m
}

func templateAdd(base string, args []string) {
	if len(args) < 1 || strings.HasPrefix(args[0], "-") {
		fmt.Fprintln(os.Stderr, templateUsage)
		os.Exit(2)
	}
	name := args[0]
	fs := flag.NewFlagSet("template add", flag.ContinueOnError)
	var members multiFlag
	fs.Var(&members, "member", "")
	prompt := fs.String("prompt", "", "")
	promptFile := fs.String("prompt-file", "", "")
	agentsFile := fs.String("agents-file", "", "")
	clihelp.ParseFlags(fs, args[1:], func() string { return templateUsage })
	var agents []templateMember
	if *agentsFile != "" {
		raw, err := os.ReadFile(*agentsFile)
		if err != nil || json.Unmarshal(raw, &agents) != nil {
			fmt.Fprintln(os.Stderr, "--agents-file must be a readable JSON list of members")
			clierr.Exit1()
		}
	} else {
		text := *prompt
		if *promptFile != "" {
			raw, err := os.ReadFile(*promptFile)
			if err != nil {
				fmt.Fprintln(os.Stderr, "Could not read --prompt-file: "+err.Error())
				clierr.Exit1()
			}
			text = string(raw)
		}
		for _, m := range members {
			parts := strings.SplitN(m, ":", 3)
			member := templateMember{Name: strings.TrimSpace(parts[0]), AgentType: "claude", Prompt: text}
			if len(parts) > 1 && strings.TrimSpace(parts[1]) != "" {
				member.AgentType = strings.TrimSpace(parts[1])
			}
			if len(parts) > 2 {
				member.Model = strings.TrimSpace(parts[2])
			}
			agents = append(agents, member)
		}
	}
	if len(agents) == 0 {
		fmt.Fprintln(os.Stderr, "A template needs at least one --member (or an --agents-file).")
		fmt.Fprintln(os.Stderr, templateUsage)
		os.Exit(2)
	}
	data, status, err := apiCallRaw("POST", base, map[string]any{"name": name, "agents": agents})
	if err != nil || (status != http.StatusCreated && status != http.StatusOK) {
		fmt.Fprintln(os.Stderr, "Could not make the template: "+clierr.Describe(err, status, data))
		clierr.Exit1()
	}
	fmt.Printf("Made template %s. It starts nothing until the Operator approves it (Playbooks page or New team).\n", name)
}
