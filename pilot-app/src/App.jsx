import { useState, useEffect } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate, useLocation } from "react-router-dom";
import { GuideVerseWidget } from "@guideverse/widget";
import { API, getSession, setSession, clearSession } from "./config.js";

function Page({ title, sub, children }) {
  useEffect(() => { document.title = `${title} – TaskFlow`; }, [title]);
  return (<><h1>{title}</h1><p className="sub">{sub}</p>{children}</>);
}

function Layout({ children }) {
  const navigate = useNavigate();
  const session = getSession();
  const token = session ? session.token : null;

  // Send the client back to the login page and forget the login.
  const forceLogout = () => {
    clearSession();
    navigate("/login", { replace: true, state: { ended: true } });
  };

  // Every 10 seconds (and when the tab is shown again) check the login is still valid.
  useEffect(() => {
    if (!token) return;
    const check = async () => {
      try {
        const res = await fetch(`${API}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.status === 401) forceLogout();
      } catch { /* network problem: try again next time */ }
    };
    const id = setInterval(check, 10000);
    const onShow = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onShow);
    check();
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onShow); };
  }, [token]);

  if (!session) return <Navigate to="/login" replace />;
  const links = [["dashboard","Dashboard"],["projects","Projects"],["tasks","Tasks"],["settings","Settings"],["billing","Billing"],["help","Help"]];
  return (
    <div className="shell">
      <nav data-guideverse-ignore>
        <div className="logo">Task<b>Flow</b></div>
        {links.map(([p, l]) => <NavLink key={p} to={"/" + p} className={({ isActive }) => isActive ? "active" : ""}>{l}</NavLink>)}
        <div className="grow" />
        <NavLink to="/login" onClick={clearSession}>Log out</NavLink>
      </nav>
      <main>{children}</main>
      <div style={{ position: "fixed", right: 0, bottom: 0 }} data-guideverse-ignore>
        <GuideVerseWidget
          apiUrl={API}
          token={session.token}
          onAuthError={forceLogout}
          onNavigate={navigate}
          tourRoutes={links.map(([p]) => "/" + p)}
        />
      </div>
    </div>
  );
}

function Login() {
  const go = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const location = useLocation();
  const [msg, setMsg] = useState(
    location.state && location.state.ended ? "Your demo access has ended. Please contact your account manager." : ""
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = "Log in – TaskFlow"; }, []);

  async function submit() {
    if (!username.trim() || !password) { setMsg("Enter your username and password."); return; }
    setBusy(true); setMsg("");
    try {
      const res = await fetch(`${API}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) { setMsg(data.error ?? "Could not log in."); return; }
      try { sessionStorage.removeItem("guideverse-greeting-dismissed"); } catch { /* ignore */ }
      setSession(data);
      go("/dashboard");
    } catch {
      setMsg("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="logo">Task<b>Flow</b></div>
      <div className="card">
        <h1 style={{ fontSize: 22 }}>Log in</h1>
        <label htmlFor="le">Username</label>
        <input id="le" value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" />
        <label htmlFor="lp">Password</label>
        <input id="lp" type="password" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && submit()} autoComplete="current-password" />
        <div className="row" style={{ marginTop: 16 }}>
          <button id="login-btn" onClick={submit} disabled={busy}>{busy ? "Logging in..." : "Log in"}</button>
          <button className="ghost" id="forgot-link" onClick={() => setMsg("Ask your account manager for a new password.")}>Forgot password</button>
        </div>
        {msg && <div className="msg bad">{msg}</div>}
      </div>
    </div>
  );
}

export default function App() {
  const go = useNavigate();
  const [projects, setProjects] = useState(["Website redesign", "Mobile app launch"]);
  const [tasks, setTasks] = useState([{ t: "Draft homepage copy", d: false }, { t: "Review budget", d: true }, { t: "Book team offsite", d: false }]);
  const [plan, setPlan] = useState("Pro");
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState("");
  const [pname, setPname] = useState(""); const [tname, setTname] = useState("");
  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(""), 2500); };
  const open = tasks.filter(t => !t.d).length;
  const Msg = () => msg ? <div className="msg">{msg}</div> : null;

  return (
    <Routes>
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="/login" element={<Login />} />

      <Route path="/dashboard" element={<Layout><Page title="Dashboard" sub="Here is where your work stands today.">
        <div className="stats">
          <div className="stat"><strong>{projects.length}</strong>Active projects</div>
          <div className="stat"><strong>{open}</strong>Open tasks</div>
          <div className="stat"><strong>{tasks.length - open}</strong>Completed</div>
        </div>
        <div className="card"><h2>Get started</h2><div className="row">
          <button id="create-project-btn" onClick={() => go("/projects")}>Create project</button>
          <button className="ghost" onClick={() => go("/tasks")}>Add a task</button></div></div>
      </Page></Layout>} />

      <Route path="/projects" element={<Layout><Page title="Projects" sub="Group related tasks under one project.">
        <div className="card"><label htmlFor="pname">Project name</label><div className="row">
          <input id="pname" value={pname} onChange={e => setPname(e.target.value)} placeholder="e.g. Q1 planning" />
          <button id="add-project-btn" onClick={() => { if (!pname.trim()) return flash("Enter a project name first."); setProjects([...projects, pname.trim()]); setPname(""); flash("Project added."); }}>Add project</button></div><Msg /></div>
        <div className="card"><h2>Your projects</h2>
          {projects.length ? <ul className="list">{projects.map((p, i) => <li key={i}><span>{p}</span><button className="danger" onClick={() => setProjects(projects.filter((_, j) => j !== i))}>Delete</button></li>)}</ul> : <p>No projects yet. Add one above.</p>}</div>
      </Page></Layout>} />

      <Route path="/tasks" element={<Layout><Page title="Tasks" sub="Add tasks and tick them off as you finish.">
        <div className="card"><label htmlFor="tname">New task</label><div className="row">
          <input id="tname" value={tname} onChange={e => setTname(e.target.value)} placeholder="What needs doing?" />
          <button id="add-task-btn" onClick={() => { if (!tname.trim()) return; setTasks([...tasks, { t: tname.trim(), d: false }]); setTname(""); }}>Add task</button></div></div>
        <div className="card"><h2>Your tasks</h2>
          {tasks.length ? <ul className="list">{tasks.map((t, i) => <li key={i} className={t.d ? "done" : ""}><span className="t">{t.t}</span><span className="row">
            <button className="ghost" onClick={() => setTasks(tasks.map((x, j) => j === i ? { ...x, d: !x.d } : x))}>{t.d ? "Reopen" : "Mark done"}</button>
            <button className="danger" onClick={() => setTasks(tasks.filter((_, j) => j !== i))}>Remove</button></span></li>)}</ul> : <p>No tasks yet. Add your first one above.</p>}</div>
      </Page></Layout>} />

      <Route path="/settings" element={<Layout><Page title="Settings" sub="Update your profile and sign-in details.">
        <div className="card"><h2>Profile</h2><label htmlFor="name">Full name</label><input id="name" defaultValue="Alex Morgan" />
          <label htmlFor="email">Email</label><input id="email" defaultValue="alex@example.com" />
          <div style={{ marginTop: 14 }}><button id="save-profile-btn" onClick={() => flash("Profile saved.")}>Save profile</button></div></div>
        <div className="card"><h2>Change password</h2><label htmlFor="pw">New password</label><input id="pw" type="password" />
          <div style={{ marginTop: 14 }}><button id="change-password-btn" className="ghost" onClick={() => flash("Password changed.")}>Change password</button></div></div>
        <div className="card"><h2>Notifications</h2><label><input type="checkbox" id="notify" defaultChecked style={{ width: "auto", marginRight: 8 }} />Email me about due tasks</label></div>
        <Msg />
      </Page></Layout>} />

      <Route path="/billing" element={<Layout><Page title="Billing" sub="Manage your plan and payment method.">
        <div className="card"><h2>Current plan</h2>
          <p><span className="pill">{plan}</span> {plan === "Pro" ? "$12 per month" : "No active subscription"}</p>
          {plan === "Pro" ? (confirm
            ? <div className="msg bad">Cancel your Pro plan? You keep access until the end of this billing month.<div className="row" style={{ marginTop: 10 }}>
                <button className="danger" id="confirm-cancel-btn" onClick={() => { setPlan("Free"); setConfirm(false); flash("Plan cancelled."); }}>Yes, cancel plan</button>
                <button className="ghost" onClick={() => setConfirm(false)}>Keep plan</button></div></div>
            : <button className="danger" id="cancel-btn" onClick={() => setConfirm(true)}>Cancel plan</button>)
            : <button id="resubscribe-btn" onClick={() => setPlan("Pro")}>Subscribe to Pro</button>}</div>
        <div className="card"><h2>Payment method</h2><label htmlFor="card">Card number</label><input id="card" placeholder="•••• •••• •••• 4242" />
          <div style={{ marginTop: 14 }}><button id="update-payment-btn" className="ghost" onClick={() => flash("Payment method updated.")}>Update payment method</button></div><Msg /></div>
      </Page></Layout>} />

      <Route path="/help" element={<Layout><Page title="Help" sub="Quick answers to common questions.">
        <div className="card">
          <details><summary>How do I reset my password?</summary><p>Open Settings, then use Change password.</p></details>
          <details><summary>How do I add a task?</summary><p>Go to Tasks, type a name, and select Add task.</p></details>
          <details><summary>How do I cancel my plan?</summary><p>Go to Billing and select Cancel plan.</p></details>
          <details><summary>Can I delete a project?</summary><p>Yes. On the Projects page, select Delete next to the project.</p></details>
        </div>
      </Page></Layout>} />
    </Routes>
  );
}
