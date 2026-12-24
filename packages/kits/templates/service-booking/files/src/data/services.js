// Services and staff. Prices in minor units (kobo): 1500000 = ₦15,000.
export const STAFF = [
  { id: "amaka", name: "Amaka", title: "Senior stylist" },
  { id: "tunde", name: "Tunde", title: "Barber" },
  { id: "zainab", name: "Zainab", title: "Nail and lash technician" },
];

export const SERVICES = [
  { id: "knotless-braids", name: "Knotless braids (mid-back)", durationMin: 240, priceMinor: 3500000, staff: ["amaka"] },
  { id: "silk-press", name: "Silk press and trim", durationMin: 90, priceMinor: 1500000, staff: ["amaka"] },
  { id: "haircut-beard", name: "Haircut and beard shape-up", durationMin: 45, priceMinor: 600000, staff: ["tunde"] },
  { id: "kids-cut", name: "Kids' haircut (under 12)", durationMin: 30, priceMinor: 350000, staff: ["tunde"] },
  { id: "gel-manicure", name: "Gel manicure", durationMin: 60, priceMinor: 800000, staff: ["zainab"] },
  { id: "lash-classic", name: "Classic lash extensions", durationMin: 90, priceMinor: 1800000, staff: ["zainab"] },
];
