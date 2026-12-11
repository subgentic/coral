package config

import (
	"net"
	"os"
	"strconv"
	"strings"
)

// ServerEndpoint is where the three environment values say Coral is, and whether any of them said (#25670). It is the one rule every command and hook
// uses, so a command, a hook and an agent tool launched with the same environment reach the same server:
//   - CORAL_URL, when set (spaces and a trailing "/" cut), is the answer, whatever CORAL_HOST and CORAL_PORT say;
//   - else CORAL_HOST and/or CORAL_PORT: host defaults to localhost, a wildcard bind address (0.0.0.0, ::) is not dialable and becomes 127.0.0.1,
//     and the port defaults to this platform's own (8450 on Windows, 8420 elsewhere);
//   - else ok is false: the caller asks the recorded server (ClientServer, ClientServerURL, or ResolveRecorded).
func ServerEndpoint(explicitURL, host, port string) (string, bool) {
	if explicitURL = strings.TrimRight(strings.TrimSpace(explicitURL), "/"); explicitURL != "" {
		return explicitURL, true
	}
	host, port = strings.TrimSpace(host), strings.TrimSpace(port)
	if host == "" && port == "" {
		return "", false
	}
	if host == "" {
		host = "localhost"
	} else if host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	if port == "" {
		port = strconv.Itoa(DefaultPort)
	}
	return "http://" + net.JoinHostPort(host, port), true
}

// EnvServer is ServerEndpoint for this process's own environment.
func EnvServer() (string, bool) {
	return ServerEndpoint(os.Getenv("CORAL_URL"), os.Getenv("CORAL_HOST"), os.Getenv("CORAL_PORT"))
}

// ClientServerURL is where a program that has no way to report an error (the agent tools, the hooks) reaches Coral: EnvServer, else LocalServerURL (the
// recorded server of the data folder, which CORAL_DATA_DIR and CORAL_DIR name, else the platform's default address).
func ClientServerURL() string {
	if u, ok := EnvServer(); ok {
		return u
	}
	return LocalServerURL()
}

// ClientServer is where a command a person types reaches Coral: EnvServer, else LocalServer (the recorded server, or the default only if it answers as a
// Coral), or the error that says what to do. Nothing is sent anywhere on an error.
func ClientServer() (string, error) {
	if u, ok := EnvServer(); ok {
		return u, nil
	}
	return LocalServer()
}
