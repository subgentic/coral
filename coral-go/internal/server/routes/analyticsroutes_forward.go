package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/server/routes/analyticsroutes"
	"github.com/subgentic/coral/internal/store"
)

// The Analytics area lives in routes/analyticsroutes (task #25656); these keep its names here for the server and the routes tests.
type (
	ActivityHandler               = analyticsroutes.ActivityHandler
	CallMetricsHandler            = analyticsroutes.CallMetricsHandler
	EfficiencyHandler             = analyticsroutes.EfficiencyHandler
	InboxVsChatHandler            = analyticsroutes.InboxVsChatHandler
	LimitWaitsHandler             = analyticsroutes.LimitWaitsHandler
	ResourceQueueAnalyticsHandler = analyticsroutes.ResourceQueueAnalyticsHandler
	SpendHandler                  = analyticsroutes.SpendHandler
	TasksAnalyticsHandler         = analyticsroutes.TasksAnalyticsHandler
	TokenUsageHandler             = analyticsroutes.TokenUsageHandler
	TrackingHandler               = analyticsroutes.TrackingHandler
)

const AnalyticsAnswerTTL = analyticsroutes.AnalyticsAnswerTTL

var (
	NewActivityHandler               = analyticsroutes.NewActivityHandler
	NewCallMetricsHandler            = analyticsroutes.NewCallMetricsHandler
	NewEfficiencyHandler             = analyticsroutes.NewEfficiencyHandler
	NewInboxVsChatHandler            = analyticsroutes.NewInboxVsChatHandler
	NewLimitWaitsHandler             = analyticsroutes.NewLimitWaitsHandler
	NewResourceQueueAnalyticsHandler = analyticsroutes.NewResourceQueueAnalyticsHandler
	NewSpendHandler                  = analyticsroutes.NewSpendHandler
	NewTasksAnalyticsHandler         = analyticsroutes.NewTasksAnalyticsHandler
	NewTokenUsageHandler             = analyticsroutes.NewTokenUsageHandler
	NewTrackingHandler               = analyticsroutes.NewTrackingHandler
)

// RequestMetrics is the call metrics middleware (analyticsroutes.RequestMetrics).
func RequestMetrics(db *store.DB) func(http.Handler) http.Handler {
	return analyticsroutes.RequestMetrics(db)
}
