package chatkit

import (
	"os"
	"sort"
	"strings"
)

func ParseSearchQuery(raw string) (phrases []string, terms []string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}

	inQuote := false
	var current strings.Builder
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch == '"' {
			if inQuote {
				str := strings.TrimSpace(current.String())
				if str != "" {
					phrases = append(phrases, strings.ToLower(str))
				}
				current.Reset()
				inQuote = false
			} else {
				str := strings.TrimSpace(current.String())
				if str != "" {
					for _, t := range strings.Fields(str) {
						terms = append(terms, strings.ToLower(t))
					}
				}
				current.Reset()
				inQuote = true
			}
		} else {
			current.WriteByte(ch)
		}
	}
	remaining := strings.TrimSpace(current.String())
	if remaining != "" {
		if inQuote {
			phrases = append(phrases, strings.ToLower(remaining))
		} else {
			for _, t := range strings.Fields(remaining) {
				terms = append(terms, strings.ToLower(t))
			}
		}
	}
	return phrases, terms
}

func MatchMessage(text string, phrases, terms []string) (bool, [][]int, []string) {
	textLower := strings.ToLower(text)
	var matchedOffsets [][]int
	var matchedTerms []string

	for _, p := range phrases {
		idx := strings.Index(textLower, p)
		if idx == -1 {
			return false, nil, nil
		}
		matchedOffsets = append(matchedOffsets, []int{idx, idx + len(p)})
		matchedTerms = append(matchedTerms, p)
	}

	for _, t := range terms {
		idx := strings.Index(textLower, t)
		if idx == -1 {
			return false, nil, nil
		}
		matchedOffsets = append(matchedOffsets, []int{idx, idx + len(t)})
		matchedTerms = append(matchedTerms, t)
	}

	sort.Slice(matchedOffsets, func(i, j int) bool {
		return matchedOffsets[i][0] < matchedOffsets[j][0]
	})

	return true, matchedOffsets, matchedTerms
}

func ExtractSearchableMessageText(msg map[string]any) string {
	var parts []string

	if text, ok := msg["text"].(string); ok && strings.TrimSpace(text) != "" {
		parts = append(parts, strings.TrimSpace(text))
	}
	if content, ok := msg["content"].(string); ok && strings.TrimSpace(content) != "" {
		c := strings.TrimSpace(content)
		if len(parts) == 0 || parts[0] != c {
			parts = append(parts, c)
		}
	}

	// Tool uses
	if rawToolUses, ok := msg["tool_uses"]; ok {
		switch tuList := rawToolUses.(type) {
		case []map[string]any:
			for _, tu := range tuList {
				appendToolUseText(&parts, tu)
			}
		case []any:
			for _, item := range tuList {
				if tu, ok := item.(map[string]any); ok {
					appendToolUseText(&parts, tu)
				}
			}
		}
	}

	return strings.Join(parts, " ")
}

func CleanWhitespace(s string) string {
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.Join(strings.Fields(s), " ")
}

func FileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func appendToolUseText(parts *[]string, tu map[string]any) {
	if desc, ok := tu["description"].(string); ok && strings.TrimSpace(desc) != "" {
		*parts = append(*parts, strings.TrimSpace(desc))
	}
	if cmd, ok := tu["command"].(string); ok && strings.TrimSpace(cmd) != "" {
		*parts = append(*parts, strings.TrimSpace(cmd))
	}
	if is, ok := tu["input_summary"].(string); ok && strings.TrimSpace(is) != "" {
		*parts = append(*parts, strings.TrimSpace(is))
	}
	if name, ok := tu["name"].(string); ok && strings.TrimSpace(name) != "" {
		*parts = append(*parts, strings.TrimSpace(name))
	}
}
