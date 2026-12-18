package resources

import "github.com/subgentic/coral/pkg/resourcequeue"

// RunPatterns returns configured pattern names for a resource and the pools
// that lend it slots or name it as their overflow box. It contains no run text.
func RunPatterns(key string, all []resourcequeue.Status) []string {
	var out []string
	seen := map[string]bool{}
	overflow := map[string]bool{}
	for _, st := range all {
		if st.Resource.Key == key {
			for _, p := range st.Resource.OverflowFor {
				overflow[p] = true
			}
		}
	}
	for _, st := range all {
		r := st.Resource
		include := r.Key == key || overflow[r.Key]
		for _, member := range r.Members {
			if member == key {
				include = true
			}
		}
		if include {
			for _, p := range r.Match {
				if !seen[p] {
					seen[p] = true
					out = append(out, p)
				}
			}
		}
	}
	return out
}
