package tunnel

// CapServerCollabPeople is the capability "server_collab_people/1" in Hello.Capabilities (Hub #379628, task #29454): on this Coral a verified server collaborator is stamped on GET /api/people,
// GET /api/people/me and GET /api/record-actors (each an OwnerSees route at the tier it always had, View: no tier is widened, and an ordinary Hub guest is not stamped), and GET /api/record-actors carries
// the stream's Hub person label like the two people reads. The handlers then answer a collaborator for every team of this computer whatever board grants they hold or held; a collaborator whose epoch
// is stale never gets that far (the stream is closed or refused, collabGate), and an unstamped request keeps the scope of its member grants. A Coral without it answers a collaborator the scope
// of their grants, as before, so the Hub offers the People list to a collaborator only where it reads this.
const CapServerCollabPeople = "server_collab_people/1"
