package tunnel

import "testing"

// Task #29090: ServerCollab is the connection's own answer, from what the Hub advertised in its Welcome, and the one a collaborator stream is checked against.
func TestClientSessionServerCollabIsWhatTheHubAdvertised(t *testing.T) {
	for _, c := range []struct {
		caps []string
		want bool
	}{
		{nil, false},
		{[]string{CapCrossTeamLinks, CapabilityLocalMode}, false},
		{[]string{"server_collab/2", "server_collab"}, false}, // another version or a bare name is not this capability
		{[]string{CapCrossTeamLinks, CapServerCollab}, true},
	} {
		cs := &ClientSession{capabilities: c.caps}
		if got := cs.ServerCollab(); got != c.want {
			t.Errorf("capabilities %v: ServerCollab() = %v, want %v", c.caps, got, c.want)
		}
		if got := cs.advertised(CapServerCollab); got != c.want {
			t.Errorf("capabilities %v: the stream check says %v", c.caps, got)
		}
	}
}
