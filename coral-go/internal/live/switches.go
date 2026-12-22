package live

import (
	"github.com/subgentic/coral/internal/settings"
)

// Switches are Coral Live's two switches, as the settings hold them. Both are off until a person turns them on. (The 15-minute wait before the first public link after a Hub switch-on is gone, Hub #365813:
// a value stored for it by an earlier build is ignored.)
type Switches struct {
	FromHub    bool   // allow_live_from_hub: the Hub's owner may start a link from the Hub
	Public     bool   // allow_public: a link may be public, with its chat
	FromHubSrc string // "here", or "hub:" and the account's label; "" when never changed
	PublicSrc  string
	HubNotice  string // the last switch the Hub turned off, as stored: "<switch>|<label>|<unix>|<stopped>"; "" when none
}

// ReadSwitches reads the two switches and who last changed each.
func ReadSwitches(m map[string]string) Switches {
	return Switches{
		FromHub:    settings.Bool(m, settings.LiveFromHub),
		Public:     settings.Bool(m, settings.LivePublic),
		FromHubSrc: settings.Raw(m, settings.LiveFromHubSrc),
		PublicSrc:  settings.Raw(m, settings.LivePublicSrc),
		HubNotice:  settings.Raw(m, settings.LiveHubNotice),
	}
}
