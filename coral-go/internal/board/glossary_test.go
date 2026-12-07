package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A board's first read seeds the 16 team words once; a removed seed does not come back.
func TestGlossarySeedsOnceAndARemovedSeedStaysRemoved(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	words, err := s.GlossaryWords(ctx, "p")
	require.NoError(t, err)
	team := 0
	for _, w := range words {
		if w.ID > 0 {
			team++
		}
	}
	assert.Equal(t, GlossarySeedCount()-len(glossaryBuiltIns), team)
	var id int64
	for _, w := range words {
		if w.ID > 0 {
			id = w.ID
			break
		}
	}
	require.NoError(t, s.RemoveGlossaryWord(ctx, "p", id))
	again, err := s.GlossaryWords(ctx, "p")
	require.NoError(t, err)
	assert.Len(t, again, len(words)-1)
}

// Security's SHOULD on #24907: an invisible or bidi format character (zero-width space, right-to-left override) in a word, a form or any text is refused,
// so the Operator cannot be shown a word that reads differently from what it is.
func TestGlossaryRefusesInvisibleAndBidiCharacters(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	for name, in := range map[string]GlossaryWord{
		"zero-width space in the word": {Term: "pa\u200bss", Meaning: "m"},
		"right-to-left override":       {Term: "ok\u202e", Meaning: "m"},
		"in a form":                    {Term: "fine", Meaning: "m", Aliases: []string{"al\u2066ias"}},
		"in the meaning":               {Term: "fine2", Meaning: "m\u202ex"},
		"in the note":                  {Term: "fine3", Meaning: "m", Note: "n\u200dote"},
	} {
		_, err := s.AddGlossaryWord(ctx, "p", in, "Dev", false)
		assert.ErrorIs(t, err, ErrGlossaryInvalid, name)
	}
	w, err := s.AddGlossaryWord(ctx, "p", GlossaryWord{Term: "naïve café", Meaning: "plain accents are fine"}, "Dev", false)
	require.NoError(t, err)
	bad := "x\u200b"
	_, err = s.EditGlossaryWord(ctx, "p", w.ID, GlossaryPatch{Term: &bad}, "Dev", false)
	assert.ErrorIs(t, err, ErrGlossaryInvalid, "an edit is checked the same way")
}
