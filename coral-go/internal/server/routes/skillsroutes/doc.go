// Package skillsroutes serves the Skills Store (goal #191): an agent's search, list, get and publish of skills (#12021), the Operator's list, approval view and decisions (#12022), the $skill menu and
// attaching a skill to a running agent (#12676, #16015), the Hub's reads and the starter skills (#12463). Moved out of package routes in slice 3 of the clean-up plan (task #25656); its identity checks
// stay in routes and come in through Hooks.
package skillsroutes
