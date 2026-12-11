// Package remoteroutes serves the multi-server hub's computers: the hub-local registry (/api/servers), a second Hub's join with a request key (#21220),
// the resolver and the proxy to each computer (/api/remote/{server}/*). It was cut out of routes (task #25656, slice 3); routes keeps the names the server,
// the provisioner and the sessions list use as aliases and forwards (remoteroutes_forward.go).
package remoteroutes
