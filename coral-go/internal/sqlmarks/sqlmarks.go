// Package sqlmarks builds the "?,?,?" of an IN (...) list: the one place the placeholders of a list of unknown length are written (#25657).
package sqlmarks

import "strings"

// Marks is n question marks joined by commas: "" for none, "?" for one, "?,?" for two. The caller puts it between the brackets of IN (...) and passes the n values as arguments.
func Marks(n int) string { return strings.TrimSuffix(strings.Repeat("?,", n), ",") }
