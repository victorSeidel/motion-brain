export const playgroundOrigin =
  "https://30e6yazdmtksx8qfobcq13ngbpiarkcphxv7taylc17vrdi16j-h1039199418.scf.usercontent.goog";
export const originCases = [
  { origin: playgroundOrigin, allowed: true },
  {
    origin: "https://another-generated-game.scf.usercontent.goog",
    allowed: true,
  },
  { origin: "null", allowed: false },
  { origin: "https://motion-brain.onrender.com", allowed: true },
  { origin: "http://localhost:3000", allowed: true },
  { origin: "https://scf.usercontent.goog.attacker.com", allowed: false },
];
