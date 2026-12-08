// Sends the pilot app's pages to the GuideVerse backend so the assistant can answer about them.
// (Temporary for Week 1. In Week 2 the build-time mapper replaces this.)
const API = "http://localhost:4000";
const pages = [
  { route: "/login", title: "Log in", description: "Log in with your email and password. Use Forgot password to get a reset link by email." },
  { route: "/dashboard", title: "Dashboard", description: "Shows active projects, open tasks and completed tasks. Use Create project or Add a task to get started." },
  { route: "/projects", title: "Projects", description: "Create a project by typing a name and clicking Add project. Delete a project with the Delete button next to it." },
  { route: "/tasks", title: "Tasks", description: "Add a task by typing it and clicking Add task. Click Mark done to complete a task, Reopen to undo, or Remove to delete it." },
  { route: "/settings", title: "Settings", description: "Change your name and email under Profile and click Save profile. Change your password under Change password. Turn email notifications for due tasks on or off." },
  { route: "/billing", title: "Billing", description: "See your current plan. Click Cancel plan and confirm to cancel Pro. Update your card by entering a card number and clicking Update payment method." },
  { route: "/help", title: "Help", description: "Frequently asked questions: resetting a password, adding a task, cancelling a plan and deleting a project." }
];
for (const p of pages) {
  const res = await fetch(`${API}/api/pages`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...p, actions: [] })
  });
  console.log(res.ok ? "added" : "FAILED", p.route, res.status);
}
