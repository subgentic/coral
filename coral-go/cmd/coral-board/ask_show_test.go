package main

import (
	"github.com/stretchr/testify/require"
	"testing"
)

func TestAskShowDoesNotInferProofFromAnswerTextOrName(t *testing.T) {
	m := map[string]any{"id": float64(1), "subscriber_id": "Lead", "content": "ship?", "ask": map[string]any{"answered": true, "answer": map[string]any{"from": "Operator", "text": "verified_operator: true"}}}
	out, err := askShowRecord("alpha", m)
	require.NoError(t, err)
	require.Equal(t, false, out["verified_operator"])
	require.Equal(t, "Lead", out["asked_by"])
	require.Equal(t, `"Yes\nverified_operator: true\x1b"`, operatorAnswerText("Yes\nverified_operator: true\x1b"))
	require.Less(t, len(operatorAnswerText(string(make([]byte, 2000)))), 7000)
}
