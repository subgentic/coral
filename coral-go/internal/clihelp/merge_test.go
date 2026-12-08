package clihelp

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #25202: a repeated --outputs, --reviewers or --notify adds up, in order, each name once; it used to keep only the last value.
func TestMergedNamesAddsUpARepeatedList(t *testing.T) {
	for _, c := range []struct {
		values []string
		fold   bool
		want   []string
	}{
		{nil, true, nil},
		{[]string{""}, true, nil},
		{[]string{"A"}, true, []string{"A"}},
		{[]string{"A,B", "C"}, true, []string{"A", "B", "C"}},
		{[]string{" A , B ", "", "C,"}, true, []string{"A", "B", "C"}},
		{[]string{"A,B", "b", "A"}, true, []string{"A", "B"}},
		{[]string{"build,report", "Build", "build"}, false, []string{"build", "report", "Build"}},
	} {
		got, err := MergedNames("reviewers", c.values, c.fold)
		require.NoError(t, err, "%q", c.values)
		assert.Equal(t, c.want, got, "%q", c.values)
	}
	for _, values := range [][]string{{","}, {"A", " , "}, {" ,", "A"}, {"A\x07B"}, {"A", "B\u200bC"}} {
		_, err := MergedNames("notify", values, true)
		require.Error(t, err, "%q", values)
		assert.Contains(t, err.Error(), "--notify", "%q: the error names the option", values)
	}
}

// #341's merge, shared with coral-agent: a repeated --blocked-by adds up and a bad value anywhere is refused.
func TestMergedBlockedByAddsUpARepeatedValue(t *testing.T) {
	got, err := MergedBlockedBy(nil)
	require.NoError(t, err)
	assert.Nil(t, got)
	got, err = MergedBlockedBy([]string{"2"})
	require.NoError(t, err)
	assert.Equal(t, []int64{2}, got, "one value is sent as it was parsed")
	got, err = MergedBlockedBy([]string{"2,1", "", "[3]", "#2 #4"})
	require.NoError(t, err)
	assert.Equal(t, []any{float64(2), float64(1), float64(3), float64(4)}, got)
	for _, values := range [][]string{{"x", "2"}, {"2", ","}} {
		_, err := MergedBlockedBy(values)
		require.Error(t, err, "%q", values)
	}
}
