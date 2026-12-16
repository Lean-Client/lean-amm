//! Exercise Lean AMM v2 through the same route suite as the Raydium example.

mod common;

use common::{run_swap_route, RouteConfig};
use titan_integration_template::your_venue::{YourVenue, PROGRAM};

#[tokio::test]
async fn swap_route_both_directions() {
    run_swap_route::<YourVenue>(RouteConfig {
        pool: std::env::var("LEAN_TEST_POOL")
            .unwrap_or_else(|_| "5CANgpGV7RjsK9SfdyLBJWL8SGpHSt4GBd1DW15xFxof".into())
            .parse()
            .expect("test pool address"),
        venue_programs: vec![PROGRAM],
    })
    .await;
}
