package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"sync/atomic"

	"github.com/jmoiron/sqlx"
)

// CountStatements makes every statement on the write and read pools add one to n, until the returned function is called. It is a seam for the work-count checks of the scale
// harness (task #29004): a rebuild must cost the same number of statements at 10 agents and at 1,000. path is this database's file (a plain, unencrypted one). Tests only: it
// swaps the pools, so nothing else may use the database while it is installed or restored.
func (d *DB) CountStatements(path string, n *atomic.Int64) (restore func()) {
	oldW, oldR := d.DB, d.readDB
	count := func(old *sqlx.DB) *sqlx.DB {
		return sqlx.NewDb(sql.OpenDB(countingConnector{old.Driver(), path, n}), old.DriverName())
	}
	d.DB = count(oldW)
	d.readDB = count(oldR)
	return func() {
		d.DB.Close()
		d.readDB.Close()
		d.DB, d.readDB = oldW, oldR
	}
}

type countingConnector struct {
	drv  driver.Driver
	path string
	n    *atomic.Int64
}

func (c countingConnector) Driver() driver.Driver { return c.drv }
func (c countingConnector) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.drv.Open(c.path)
	if err != nil {
		return nil, err
	}
	return countingConn{conn, c.n}, nil
}

type countingConn struct {
	driver.Conn
	n *atomic.Int64
}

func (c countingConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	c.n.Add(1)
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, q, args)
}

func (c countingConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	c.n.Add(1)
	return c.Conn.(driver.ExecerContext).ExecContext(ctx, q, args)
}
