package routes

import "github.com/subgentic/coral/internal/server/routes/chatkit"

// The chat and transcript helpers the sessions, saved and history code share live in routes/chatkit (task #25656); these keep
// their names here. The search budgets are read as chatkit.HistoryBudget* where they are used, so a change there is seen here.
var (
	chatTitle                    = chatkit.ChatTitle
	markdownLine                 = chatkit.MarkdownLine
	messageKey                   = chatkit.MessageKey
	messageKeySecretFor          = chatkit.MessageKeySecretFor
	withKeys                     = chatkit.WithKeys
	findKey                      = chatkit.FindKey
	writeKeyLookup               = chatkit.WriteKeyLookup
	chatSlice                    = chatkit.ChatSlice
	historyFile                  = chatkit.HistoryFile
	rawNeedles                   = chatkit.RawNeedles
	takeHistorySlot              = chatkit.TakeHistorySlot
	parseSearchQuery             = chatkit.ParseSearchQuery
	matchMessage                 = chatkit.MatchMessage
	extractSearchableMessageText = chatkit.ExtractSearchableMessageText
	cleanWhitespace              = chatkit.CleanWhitespace
	fileExists                   = chatkit.FileExists
	transcriptStart              = chatkit.TranscriptStart
	nativeResumeID               = chatkit.NativeResumeID
	historyScanSlot              = chatkit.HistoryScanSlot // the one scan slot (a channel: the same one)
)

const chatTitleLimit = chatkit.ChatTitleLimit
