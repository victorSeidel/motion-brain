export const profileNames = [
  "motion-paddle",
  "motion-racket",
  "motion-golf",
  "motion-bowling",
  "motion-boxing",
  "steering-wheel",
  "generic-motion",
  "custom",
] as const;
export const profiles = profileNames.map((id, i) => ({
  id,
  label: id.replaceAll("-", " "),
  sensitivity: id === "steering-wheel" ? 0.7 : 1,
  hz: 30,
  buttons: ["primary", "secondary"],
  calibrationInstructions:
    "Hold the phone comfortably in your neutral pose, then tap Calibrate.",
  gestureThreshold: i === 2 ? 15 : 10,
  axisMapping: { x: "x", y: "y", z: "z" },
  haptics: true,
  color: ["#80f5c2", "#8cb8ff", "#e8cb7e", "#f8a0b9"][i % 4],
}));
