package gdocsync

import (
	"context"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const v1 = `# Plan

The launch is on Friday and the team is ready.

- ship the build
- tell the users

## Risks

Nothing known.
`

func paras(f *fakeDrive) []Para { return append([]Para(nil), f.paras...) }

func TestPushMakesADocFromMarkdownAndUpdateKeepsItsId(t *testing.T) {
	f, c := newFake(t)
	id, err := c.Push(context.Background(), "Plan", v1)
	require.NoError(t, err)
	assert.Equal(t, "doc1", id)
	assert.Equal(t, ParseMarkdown(v1), paras(f), "Drive converted the Markdown")
	require.NoError(t, c.Update(context.Background(), id, v1+"\nMore.\n"))
	assert.Equal(t, "More.", f.paras[len(f.paras)-1].Text)
}

// the Operator: "we can just send the changes". Each case revises the Markdown and the patched Doc must equal the revised paragraphs, with only the changed ranges sent.
func TestPatchSendsOnlyTheChangesAndTheDocEndsUpAsTheRevision(t *testing.T) {
	cases := map[string]string{
		"a word changed in a paragraph": strings.Replace(v1, "on Friday", "on Monday", 1),
		"a paragraph inserted":          strings.Replace(v1, "## Risks", "Mind the gap.\n\n## Risks", 1),
		"a paragraph appended":          v1 + "\nThe end.\n",
		"a middle paragraph deleted":    strings.Replace(v1, "The launch is on Friday and the team is ready.\n\n", "", 1),
		"the last paragraph deleted":    strings.Replace(v1, "\nNothing known.\n", "", 1),
		"a bullet added":                strings.Replace(v1, "- tell the users\n", "- tell the users\n- thank the team\n", 1),
		"a heading restyled":            strings.Replace(v1, "## Risks", "### Risks", 1),
		"a bullet made a paragraph":     strings.Replace(v1, "- ship the build", "ship the build", 1),
		"emoji text changed":            strings.Replace(v1, "ready.", "ready 🎉 now.", 1),
		"two changes at once":           strings.Replace(strings.Replace(v1, "Friday", "Monday", 1), "Nothing known.", "One thing.", 1),
	}
	for name, revised := range cases {
		t.Run(name, func(t *testing.T) {
			f, c := newFake(t)
			ctx := context.Background()
			id, err := c.Push(ctx, "Plan", v1)
			require.NoError(t, err)
			n, err := c.Patch(ctx, id, revised)
			require.NoError(t, err)
			assert.Greater(t, n, 0)
			assert.Equal(t, ParseMarkdown(revised), paras(f), "the Doc is the revision")
			// a second patch of the same Markdown sends nothing
			n, err = c.Patch(ctx, id, revised)
			require.NoError(t, err)
			assert.Zero(t, n, "nothing left to send")
		})
	}
}

func TestPatchOnlyReplacesTheMiddleOfAChangedParagraph(t *testing.T) {
	f, c := newFake(t)
	ctx := context.Background()
	_, err := c.Push(ctx, "Plan", v1)
	require.NoError(t, err)
	_, err = c.Patch(ctx, "doc1", strings.Replace(v1, "on Friday and", "on Monday and", 1))
	require.NoError(t, err)
	require.Len(t, f.requests, 1)
	var del, ins int
	for _, rq := range f.requests[0] {
		if rq["deleteContentRange"] != nil {
			r := rq["deleteContentRange"].(map[string]any)["range"].(map[string]any)
			del = int(r["endIndex"].(float64)) - int(r["startIndex"].(float64))
		}
		if rq["insertText"] != nil {
			ins = len(rq["insertText"].(map[string]any)["text"].(string))
		}
	}
	assert.Equal(t, len("Fri"), del, "only the letters that differ are deleted (Friday and Monday share \"day\"), so a comment on the rest of the paragraph keeps its text")
	assert.Equal(t, len("Mon"), ins)
}

func TestPatchSendsRequestsFromTheEndBackToTheStart(t *testing.T) {
	f, c := newFake(t)
	ctx := context.Background()
	_, err := c.Push(ctx, "Plan", v1)
	require.NoError(t, err)
	_, err = c.Patch(ctx, "doc1", strings.Replace(strings.Replace(v1, "Friday", "Monday", 1), "Nothing known.", "One thing.", 1))
	require.NoError(t, err)
	last := 1 << 30
	for _, rq := range f.requests[0] {
		var at int
		if rq["deleteContentRange"] != nil {
			at = int(rq["deleteContentRange"].(map[string]any)["range"].(map[string]any)["startIndex"].(float64))
		} else if rq["insertText"] != nil {
			at = int(rq["insertText"].(map[string]any)["location"].(map[string]any)["index"].(float64))
		} else {
			continue
		}
		assert.LessOrEqual(t, at, last, "a later request never sits after an earlier one")
		last = at
	}
}

func TestPatchIsRefusedWhenAPersonEditedTheDocMeanwhile(t *testing.T) {
	f, c := newFake(t)
	ctx := context.Background()
	_, err := c.Push(ctx, "Plan", v1)
	require.NoError(t, err)
	f.afterGet = func() { // a person types in the Doc after Coral read it and before it sends
		f.rev++
		f.paras[1].Text = "A person rewrote this."
		f.afterGet = nil
	}
	_, err = c.Patch(ctx, "doc1", strings.Replace(v1, "Friday", "Monday", 1))
	assert.True(t, errors.Is(err, ErrDocChanged), "got %v", err)
	assert.Equal(t, "A person rewrote this.", f.paras[1].Text, "the person's edit was not overwritten")
	assert.Empty(t, f.requests, "no request was applied")
}

func TestCommentsPageAndSkipDeleted(t *testing.T) {
	f, c := newFake(t)
	for _, id := range []string{"c1", "c2", "c3", "c4", "c5"} {
		f.comments = append(f.comments, &Comment{ID: id, Content: id, Deleted: id == "c3"})
	}
	got, err := c.Comments(context.Background(), "doc1")
	require.NoError(t, err)
	var ids []string
	for _, cm := range got {
		ids = append(ids, cm.ID)
	}
	assert.Equal(t, []string{"c1", "c2", "c4", "c5"}, ids, "every page read, deleted ones left out")
}

func TestToCoralMapsTheQuoteTheAuthorAndTheReplies(t *testing.T) {
	var cm Comment
	cm.ID, cm.Content, cm.Author = "c1", "Is Friday firm?", Author{DisplayName: "Dana"}
	cm.QuotedFileContent.Value = "on Friday"
	cm.Replies = []Reply{{Content: "Yes.", Author: Author{DisplayName: "Lee"}}, {Action: "resolve", Author: Author{DisplayName: "Lee"}}}
	cm.Resolved = true
	got := ToCoral(cm, v1)
	assert.Equal(t, "on Friday", got.Anchor.Quote)
	assert.Contains(t, got.Anchor.Prefix, "launch is")
	assert.Contains(t, got.Anchor.Suffix, "and the team")
	assert.Equal(t, "[Dana] Is Friday firm?", got.Body)
	assert.Equal(t, []string{"[Lee] Yes."}, got.Replies, "a bare resolve is the flag, not a message")
	assert.True(t, got.Resolved)
	whole := ToCoral(Comment{ID: "c2", Content: "Looks good"}, v1)
	assert.True(t, whole.Anchor.Whole, "a comment with no quote is on the whole document")
}

func TestTheTokenNeverAppearsInAnError(t *testing.T) {
	f, c := newFake(t)
	f.token = "other"
	_, err := c.Comments(context.Background(), "doc1")
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "tok-SECRET-123")
	c.base = "http://127.0.0.1:1"
	_, err = c.Comments(context.Background(), "doc1")
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "tok-SECRET-123")
}

func TestARateLimitedReadIsRetriedThenSucceeds(t *testing.T) {
	f, c := newFake(t)
	f.fail429 = 2
	var slept int
	c.Sleep = func(time.Duration) { slept++ }
	_, err := c.Comments(context.Background(), "doc1")
	require.NoError(t, err)
	assert.Equal(t, 2, slept)
}

// #19947: a write is not retried. A lost response to Push or Reply would make a second Doc or a second reply if it were sent again; a read is safe to repeat.
func TestAWriteIsNeverRetriedButAReadIs(t *testing.T) {
	ctx := context.Background()
	f, c := newFake(t)
	f.comments = []*Comment{{ID: "a"}}

	f.fail429 = 1
	_, err := c.Push(ctx, "Plan", v1)
	require.Error(t, err, "a refused Push is reported, not sent again")
	assert.Equal(t, 1, f.countCalls("POST /upload/drive/v3/files"), "one request, so no second Doc")

	f.fail429 = 1
	err = c.Reply(ctx, "doc1", "a", "Done.", "resolve")
	require.Error(t, err)
	assert.Equal(t, 1, f.countCalls("POST /drive/v3/files/doc1/comments/a/replies"))
	assert.Empty(t, f.comments[0].Replies, "and no reply was made")

	_, err = c.Push(ctx, "Plan", v1)
	require.NoError(t, err)
	f.afterGet = func() { f.fail429 = 1 } // the read goes through; the write that follows is the one refused
	n, err := c.Patch(ctx, "doc1", strings.Replace(v1, "Friday", "Monday", 1))
	require.Error(t, err, "a refused batchUpdate is not sent again either")
	assert.Zero(t, n)
	assert.Equal(t, 1, f.countCalls("POST /v1/documents/doc1:batchUpdate"))

	f.fail429 = 2
	got, err := c.Comments(ctx, "doc1")
	require.NoError(t, err, "a read is retried through the rate limit")
	assert.Len(t, got, 1)
}

func TestAnEmptyTokenIsRefusedBeforeAnyRequest(t *testing.T) {
	for _, tok := range []string{"", "  \n"} {
		f, c := newFake(t)
		c.TokenFunc = func() (string, error) { return tok, nil }
		_, err := c.Comments(context.Background(), "doc1")
		require.Error(t, err)
		assert.Contains(t, err.Error(), "empty token")
		assert.Empty(t, f.calls, "nothing was sent without a credential")
	}
}

// #19950, QA2: outside a test the client talks to Google and only Google.
type recordTransport struct{ urls []string }

func (r *recordTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r.urls = append(r.urls, req.URL.String())
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"comments":[]}`)), Header: http.Header{}, Request: req}, nil
}

func TestTheClientIsPinnedToGoogleOutsideATest(t *testing.T) {
	rt := &recordTransport{}
	c := &Client{HTTP: &http.Client{Transport: rt}, TokenFunc: func() (string, error) { return "t", nil }}
	_, err := c.Comments(context.Background(), "abc")
	require.NoError(t, err)
	require.Len(t, rt.urls, 1)
	assert.True(t, strings.HasPrefix(rt.urls[0], "https://www.googleapis.com/drive/v3/files/abc/comments"), rt.urls[0])
	nc := NewClient(func() (string, error) { return "t", nil })
	assert.Equal(t, "https://www.googleapis.com", nc.baseURL())
	// there is no exported way to point a client elsewhere: no exported field holds a base URL
	rtype := reflect.TypeOf(Client{})
	for i := 0; i < rtype.NumField(); i++ {
		if rtype.Field(i).IsExported() {
			assert.NotContains(t, strings.ToLower(rtype.Field(i).Name), "url", "an exported URL field would let a caller send the token elsewhere")
		}
	}
}
