package board

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// task #27807: PrivateArtifacts answers the same through its three ways of reading: the ids bound into a query (a few ids), the whole table of marks (many ids, few marks) and the ids again (more marks than the
// table read allows).
func TestPrivateArtifactsAnswersTheSameWhicheverWayItReads(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	id := func(n int) string { return fmt.Sprintf("%064x", n) }
	var many []string
	for i := range 300 {
		many = append(many, id(i))
	}
	private := map[string]bool{}
	mark := func(n int) {
		require.NoError(t, s.SetArtifactPrivate(ctx, id(n), true, "Operator"))
		private[id(n)] = true
	}
	check := func(what string, asked []string) {
		got, err := s.PrivateArtifacts(ctx, asked)
		require.NoError(t, err, what)
		want := map[string]bool{}
		for _, a := range asked {
			if private[a] {
				want[a] = true
			}
		}
		require.Equal(t, want, got, what)
	}
	check("no marks, few ids", many[:10])
	check("no marks, many ids", many)
	mark(3)
	mark(250)
	mark(100000) // marked, not asked
	check("few marks, few ids", many[:10])
	check("few marks, many ids", many)
	for i := 1000; i < 1000+privateWholeTableMax+1; i++ { // more marks than the table read takes: the ids are asked for
		mark(i)
	}
	check("many marks, many ids", append(append([]string(nil), many...), id(1500), id(1999)))
}
