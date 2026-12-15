// Where the GuideVerse backend lives.
// - While you develop (npm run dev:pilot): the backend on this laptop.
// - In the built site served by the backend: the same address the page came from,
//   so it works through a public link on any laptop.
export const API = import.meta.env.PROD ? window.location.origin : "http://localhost:4000";
