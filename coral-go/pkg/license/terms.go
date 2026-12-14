// Package license holds Coral's Terms of Service: the text a user accepts and
// its version. It has no dependencies, so the Coral Hub imports it to show the
// exact terms of the Coral release it pins and to check the version a machine
// reports when it enrolls (#3149).
package license

import (
	"crypto/sha256"
	"encoding/hex"
)

// EULAVersion identifies EULAText: the date the text last changed (YYYY-MM-DD).
// Whenever the text changes, set this to that day; TestEULAVersionMatchesText
// pins the text's digest to the version, so one cannot change without the other.
const EULAVersion = "2026-12-14"

// EULAText is the plain-text Terms of Service.
const EULAText = `CORAL AI — TERMS OF SERVICE

1. Acceptance of Terms and Age Requirement
By downloading, installing or using Coral AI, provided by subgentic LLC, you agree to be bound by these Terms of Service. You must be 18 years of age or older to use this application.

2. Free and Open Source
Coral AI is free. There is no fee to download or use it, and no purchase, subscription, renewal or refund. The Coral AI source code is open source under the Apache License, Version 2.0; the license text is the LICENSE file in the Coral AI repository and ships with the software. Your rights to use, copy, modify and distribute the code are the rights that license gives you. These Terms cover your use of the Coral AI application and do not take away any right the Apache License 2.0 gives you. These terms cover the Coral app. Coral Hub is a separate service with its own terms.

3. Your Agents and Your Logins
Coral AI runs command-line agents that you install and sign in to yourself (for example Claude Code, Codex or Gemini CLI), as the unmodified programs their providers publish. Each agent uses the sign-in or key you gave that agent's own program. Coral AI does not collect, store or proxy those credentials, and does not send them to subgentic LLC or anyone else. Coral AI is a graphical interface and message board for those agents. It has no autonomous decision-making of its own.

4. Work You Schedule
Coral AI starts an agent when you start it. Coral AI also runs claude -p, or another agent CLI's non-interactive print mode, by itself only for background work you schedule or turn on: for example a workflow, a scheduled job or an automation you enable. Coral AI does not start that kind of run for work you did not schedule or turn on. You can see and turn off what you scheduled in Coral AI at any time.

5. Provider Terms Are Yours to Follow
You are responsible for following the terms, usage policies and plan limits of every provider whose agent, model or service you use through Coral AI, including whether and how your account may be used with the tools you choose. subgentic LLC does not state or guarantee what any provider permits, and it is not responsible for any loss of access, data or prepaid funds that results from an action a provider takes on your account.

6. Your Responsibility for Agent Actions
You keep full agency over, and total responsibility for, reviewing, validating and starting any action an agent takes, including file changes and running code on your computer. subgentic LLC disclaims all liability for damage that results from how you use the underlying agents.

7. Intellectual Property Allocation
You retain all ownership rights, title and interest in your input data, prompts and code. subgentic LLC claims no ownership over the code or text the AI models generate and assigns any rights it may have in those outputs to you. You take on the legal risk of using AI-generated code in your projects, and subgentic LLC gives no warranty of non-infringement. Rights in the Coral AI application itself belong to subgentic LLC and its contributors and are licensed to you under the Apache License 2.0.

8. Disclaimer of Warranties and Limit of Liability
Coral AI is provided "as is" and "with all faults." subgentic LLC makes an effective disclaimer of every implied warranty, including merchantability and fitness for a particular purpose. We do not guarantee that the software will be error-free, or that access to upstream AI providers will stay uninterrupted. To the fullest extent the law allows, subgentic LLC is not liable for any indirect, incidental, special, consequential or punitive damages, or for lost data or profits, arising from your use of Coral AI. This section and the warranty and liability terms of the Apache License 2.0 apply together, and where they differ the one more protective of subgentic LLC applies, as far as the law allows.

(c) 2026 Subgentic.ai - coralai.ai
`

// EULADigest is the hex SHA-256 of EULAText.
func EULADigest() string {
	sum := sha256.Sum256([]byte(EULAText))
	return hex.EncodeToString(sum[:])
}

// earlierAccepted is the terms versions whose acceptance still counts under the current ones, version -> the SHA-256 of that text. A person who accepted one is never stopped
// or asked again by an upgrade (the new terms are free and open source: nothing in them takes something away); the Coral Hub may still confirm one of them (#26369).
var earlierAccepted = map[string]string{
	"2026-03-26": "c1997b07a78b0d69b607e66129caeb0738bd73fce178a739d9e3d515b47e13af",
}

// AcceptedEarlier reports whether version with this text digest is an earlier terms version whose acceptance carries over to the current terms.
func AcceptedEarlier(version, digest string) bool {
	d, ok := earlierAccepted[version]
	return ok && d == digest
}

// AcceptedEarlierVersion reports whether version is an earlier terms version whose acceptance carries over, and gives the digest of its text.
func AcceptedEarlierVersion(version string) (digest string, ok bool) {
	digest, ok = earlierAccepted[version]
	return digest, ok
}
