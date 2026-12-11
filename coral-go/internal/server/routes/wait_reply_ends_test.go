package routes

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25913: a reply to a message ends its author's wait, even when the reply names only someone else (or no one) and the replier is not who the author waited on. Two replies to the Reviewer's
// message left "Reviewer has waited 40+ min on you" standing, because a reply-to by itself ended nothing.
func TestAReplyToTheWaitersMessageEndsItsWait(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, content, replier, waitsOn string
		ends                            bool
	}{
		{"the awaited member replies naming only someone else", "@Other fyi", "Lead", "Lead", true},
		{"a reply that names no one", "here you go", "Lead", "Lead", true},
		{"another member replies to a wait on the lead", "@Lead over to you", "Other", "Lead", true},
		{"a post that is not a reply, naming only someone else, ends nothing", "", "Lead", "Lead", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newWaitRig(t)
			asked, err := w.h.bs.PostMessage(ctx, "team", "Worker", "is this ready to merge?", nil)
			require.NoError(t, err)
			w.wait("Worker", tc.waitsOn)
			body := fmt.Sprintf(`{"subscriber_id":%q,"content":%q,"reply_to":%d}`, tc.replier, tc.content, asked.ID)
			if tc.content == "" {
				body = fmt.Sprintf(`{"subscriber_id":%q,"content":"@Other fyi"}`, tc.replier)
			}
			require.Equal(t, 200, w.do("POST", "/api/board/team/messages", body, "token:"+tc.replier))
			w.h.WaitBackground()
			assert.Equal(t, !tc.ends, w.parked("Worker"))
		})
	}
}
