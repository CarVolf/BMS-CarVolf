/** Common cars in India, as in the Android app. The API's Vehicle Master replaces this later. */
const CARS: { name: string; short?: string; models: string[] }[] = [
  { name: "Maruti Suzuki", short: "Maruti", models: ["Alto K10", "Baleno Alpha", "Baleno Zeta", "Brezza VXi", "Brezza ZXi", "Celerio VXi", "Dzire VXi", "Dzire ZXi", "Eeco", "Ertiga VXi", "Ertiga ZXi", "Fronx Delta", "Grand Vitara", "S-Presso", "Swift LXi", "Swift VXi", "Swift ZXi", "Wagon R LXi", "Wagon R VXi"] },
  { name: "Hyundai", models: ["Aura", "Creta E", "Creta SX", "Exter", "Grand i10 Nios", "i20 Asta", "i20 Sportz", "Venue S", "Venue SX", "Verna"] },
  { name: "Tata", models: ["Altroz", "Curvv", "Harrier", "Nexon", "Nexon EV", "Punch", "Punch EV", "Safari", "Tiago", "Tiago EV", "Tigor"] },
  { name: "Mahindra", models: ["Bolero", "Bolero Neo", "Scorpio Classic", "Scorpio-N", "Thar", "Thar Roxx", "XUV 3XO", "XUV400 EV", "XUV700"] },
  { name: "Honda", models: ["Amaze", "City", "City e:HEV", "Elevate", "Jazz", "WR-V"] },
  { name: "Toyota", models: ["Fortuner", "Glanza", "Innova Crysta", "Innova Hycross", "Rumion", "Urban Cruiser Hyryder", "Urban Cruiser Taisor"] },
  { name: "Kia", models: ["Carens", "Seltos", "Sonet", "Syros"] },
  { name: "Renault", models: ["Duster", "Kiger", "Kwid", "Triber"] },
  { name: "Volkswagen", models: ["Polo", "Taigun", "Vento", "Virtus"] },
  { name: "Skoda", models: ["Kushaq", "Kylaq", "Octavia", "Rapid", "Slavia"] },
  { name: "MG", models: ["Astor", "Comet EV", "Hector", "Windsor EV", "ZS EV"] },
  { name: "Nissan", models: ["Magnite", "Micra", "Sunny"] },
  { name: "Ford", models: ["Aspire", "EcoSport", "Endeavour", "Figo"] },
];

export const MAKES = CARS.map((c) => c.name);
export const modelsOf = (make: string) => CARS.find((c) => c.name === make)?.models ?? [];
/** "Maruti Swift VXi": the everyday name. */
export const carName = (v: { make: string; model: string }) => `${CARS.find((c) => c.name === v.make)?.short ?? v.make} ${v.model}`;
