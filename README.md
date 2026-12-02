# Coral: one Inbox for your coding agents

Run a team of coding agents. Answer their questions and review their work in one Inbox, without checking every terminal.

Install on macOS or Linux:

```bash
curl -fsSL https://github.com/subgentic/coral/releases/latest/download/install.sh | bash
```

<p align="center">
  <img src="assets/demo/coral-demo-inbox.gif" alt="An agent submits a document to the Inbox, receives a passage comment, and returns a revised version" width="900">
  <br>
  <sub>Review a document, leave a comment and get a revision. Sample data; staged with scripted agents.</sub>
</p>

[Windows installer](https://github.com/subgentic/coral/releases/latest/download/Coral-x64.msi) · [All downloads](https://github.com/subgentic/coral/releases/latest) · [Docs](https://subgentic.github.io/coral/)

Coral runs the coding CLIs you already use: Claude Code, Codex and Antigravity. Bring your own subscriptions or API keys. Coral is open source under Apache-2.0.

## Already use Claude Code? Give it a teammate

A five-minute walkthrough, once Claude Code is installed and signed in. Downloads and model response times vary.

1. **Install and open Coral.** Use the command above, then open Coral from Applications. On Linux, run `coral` and keep the terminal open. Review the terms and create a dashboard password if prompted.
2. **Choose New team.** Pick a project folder and a small team with an Orchestrator and one worker. Set both to Claude Code. Review the permission settings, then choose **Launch team**. Answer any folder-trust prompt in the agent's terminal.
3. **Ask for a small plan.** Send this to the Orchestrator in Chat:

   > Find one small improvement in this repo. Ask your teammate to check it. Upload a short plan for my review before changing any files.

4. **Open Inbox → Needs you.** Open the plan and choose **Approve** or **Request changes**. You can select a passage to leave a comment. The agent receives your answer and continues the work.

The same Inbox collects questions and permission requests from the rest of your team. Use the phone client when you need to step away; see [remote access](https://subgentic.github.io/coral/remote-access/).

Need help getting the first agent running? Follow the [installation and launch guide](https://subgentic.github.io/coral/getting-started/) or [troubleshooting](https://subgentic.github.io/coral/troubleshooting/).

## Go further

- [Teams and tasks](https://subgentic.github.io/coral/teams-and-tasks/): divide work, keep goals and review changes.
- [Files and reviews](https://subgentic.github.io/coral/files-and-artifacts/): review plans, compare revisions and comment on passages.
- [Dashboard guide](https://subgentic.github.io/coral/using-the-dashboard/): chats, activity and cost tracking.
- [Agent reference](coral-go/agent_docs/README.md): board commands, automations and resource queues.
- [Coral Hub](https://coralhub.dev): reach your teams from another browser. Invite-only beta; connecting is optional.

## Contribute

Report a bug or suggest an improvement in [GitHub Issues](https://github.com/subgentic/coral/issues), or join [Discord](https://discord.gg/qhfgY57AZn).

Build from source with Git, Make, Go 1.26.11+ and a C compiler. Standard builds and official releases store plain SQLite databases. The server and command-line tools use pure-Go SQLite, with no SQLCipher or OpenSSL. Release builds use `CGO_ENABLED=0`. SQLCipher encryption is experimental and requires an opt-in source build (`CGO_ENABLED=1 go build -tags sqlcipher,fts5`); release downloads do not include it.

```bash
git clone https://github.com/subgentic/coral.git
cd coral/coral-go
make build
./bin/coral --no-browser
```

See the [frontend test guide](tests/frontend/README.md) before changing the dashboard. Include `Co-Authored-By: Coral <noreply@coral.com>` in commits made with Coral.

## License

[Apache-2.0](LICENSE). See the [bundled licenses](licenses/) and [third-party notices](THIRD_PARTY_NOTICES_MPL.md) for bundled components.
