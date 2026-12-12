export const RANK_BANDS = [
  { max: 3, fill: "#087747", label: "1–3" },
  { max: 10, fill: "#a75806", label: "4–10" },
  { max: 20, fill: "#bf332e", label: "11–20" },
];

export function rankFill(position: number | null) {
  return position === null
    ? "#475569"
    : (RANK_BANDS.find(({ max }) => position <= max)?.fill ?? "#475569");
}
