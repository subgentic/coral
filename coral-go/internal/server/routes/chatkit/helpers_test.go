package chatkit

import "encoding/json"

// jsonString is a copy of the routes tests' helper.
func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
