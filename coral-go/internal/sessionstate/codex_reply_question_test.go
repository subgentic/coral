package sessionstate

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestReplyQuestionIsAttentionWithoutABlockingDialog(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name string
		in   Input
		want bool
	}{
		{"idle", Input{Events: []Event{{Type: "stop", At: now}}}, true},
		{"working", Input{Events: []Event{{Type: "prompt_submit", At: now}}}, false},
		{"ended", Input{Events: []Event{{Type: "session_end", At: now}}}, false},
		{"failed", Input{Events: []Event{{Type: "stop", At: now, Failed: true}}}, false},
		{"asleep", Input{Sleeping: true}, false},
		{"archived", Input{Archived: true}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.in.ReplyQuestion, tc.in.ReplyQuestionAt = "Please approve this plan.", now
			st := Derive(tc.in)
			require.Equal(t, tc.want, st.NeedsInput)
			require.False(t, st.OwnRequest, "a chat question never holds the person's input")
			if tc.want {
				require.Equal(t, "question", st.WaitingKind)
				require.False(t, st.Working)
				require.Equal(t, now, st.WaitingSince)
			}
		})
	}
}
