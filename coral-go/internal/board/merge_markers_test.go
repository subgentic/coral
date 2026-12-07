package board

import (
	"github.com/stretchr/testify/require"
	"testing"
)

func TestMarkerStageIsAccepted(t *testing.T) {
	_, err := stageQueue(MergeStage{Key: "approved"}, MergeStage{Key: "staging", Reached: &MergeStageReached{Marker: "staging"}}).clean()
	require.NoError(t, err)
}
