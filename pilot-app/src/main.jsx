import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { initGuideVerse } from "@guideverse/sdk";
import App from "./App.jsx";
import "./styles.css";

initGuideVerse({ apiUrl: "http://localhost:4000" });

createRoot(document.getElementById("root")).render(
  <BrowserRouter><App /></BrowserRouter>
);
