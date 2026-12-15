package routes

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Count both reads and writes on this fixture's SQLite connections.
type needsConnector struct {
	drv  driver.Driver
	path string
	n    *atomic.Int64
}

func (c needsConnector) Driver() driver.Driver { return c.drv }
func (c needsConnector) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.drv.Open(c.path)
	if err != nil {
		return nil, err
	}
	return needsConn{conn, c.n}, nil
}

type needsConn struct {
	driver.Conn
	n *atomic.Int64
}

func (c needsConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	c.n.Add(1)
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, q, args)
}
func (c needsConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	c.n.Add(1)
	return c.Conn.(driver.ExecerContext).ExecContext(ctx, q, args)
}

func TestNeedsYouQueryCount(t *testing.T) {
	for _, size := range []int{4, 80} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			ctx := context.Background()
			path := filepath.Join(t.TempDir(), "board.db")
			bs, err := boardtest.Open(path)
			require.NoError(t, err)
			defer bs.Close()
			h := NewBoardHandler(bs)
			defer h.WaitBackground()
			for _, team := range []string{"alpha", "beta"} {
				var root int64
				for i := 0; i < size; i++ {
					task, err := bs.CreateTask(ctx, team, "task", "", "medium", "Lead")
					require.NoError(t, err)
					q, err := bs.PostMessageForTask(ctx, team, "Lead", "@Operator choose", nil, "", &task.ID)
					require.NoError(t, err)
					require.NoError(t, bs.RecordAsk(ctx, team, q, []string{board.OperatorName}))
					require.NoError(t, bs.RecordAskSubject(ctx, team, q.ID, 0, task.ID, true))
					switch i % 4 {
					case 0:
						root = q.ID
					case 1:
						require.NoError(t, bs.LinkAsk(ctx, team, q.ID, root))
					case 2:
						a, err := bs.PostMessage(ctx, team, board.OperatorName, "yes", nil)
						require.NoError(t, err)
						require.NoError(t, bs.RecordReply(ctx, team, a.ID, q.ID))
					case 3:
						_, err := bs.PostMessageForTask(ctx, team, "Lead", "updated", nil, "", &task.ID)
						require.NoError(t, err)
					}
				}
			}
			var n atomic.Int64
			for _, pool := range []*sql.DB{bs.Writer().DB, bs.Reader().DB} {
				counted := sql.OpenDB(needsConnector{pool.Driver(), path, &n})
				defer counted.Close()
				if pool == bs.Writer().DB {
					bs.Writer().DB = counted
					defer func() { bs.Writer().DB = pool }()
				}
				if pool == bs.Reader().DB {
					bs.Reader().DB = counted
					defer func() { bs.Reader().DB = pool }()
				}
			}
			code, body := readNeedsYou(t, h, "", asPerson)
			require.Equal(t, http.StatusOK, code)
			require.EqualValues(t, size, body["count"])
			for _, item := range needsYouItems(body) {
				require.Equal(t, "task", item["task_title"])
			}
			t.Logf("%d statements for %d asks", n.Load(), 2*size)
			require.LessOrEqual(t, n.Load(), int64(45))
		})
	}
}
