// Package routekit is what every area of the HTTP routes shares (task #25654, the clean-up plan's slice 2): the JSON reply and its error
// envelope, reading a request's body, path and query values, list paging, and (next) the checks of who is calling. It was cut out of package
// routes with no change in behaviour, so an area can move out of routes and keep calling the same helpers. Package routes forwards its old
// short names (routekit_forward.go); code in a new area package calls these directly.
package routekit
