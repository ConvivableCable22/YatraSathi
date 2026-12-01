export const CABS_CONFIG = {
  gstRate: 0.05,
  minLeadTimeMins: 30,
  vehicles: [
    { id: 'hatchback', name: 'Hatchback (WagonR / Swift)', seats: 4, baseFareINR: 199, perKmINR: 13, hourlyINR: 280 },
    { id: 'sedan', name: 'Sedan (Dzire / Etios)', seats: 4, baseFareINR: 299, perKmINR: 16, hourlyINR: 360 },
    { id: 'suv', name: 'SUV (Innova Crysta)', seats: 6, baseFareINR: 499, perKmINR: 22, hourlyINR: 520 },
    { id: 'tempo', name: 'Tempo Traveller (12-seater)', seats: 12, baseFareINR: 899, perKmINR: 30, hourlyINR: 800 },
  ],
  presets: [
    { id: 'del-jai', pickup: 'New Delhi Airport (T3)', drop: 'Jaipur (MI Road)', distanceKm: 268 },
    { id: 'bom-pnq', pickup: 'Mumbai Airport (T2)', drop: 'Pune (Shivajinagar)', distanceKm: 155 },
    { id: 'blr-mys', pickup: 'Bengaluru (Indiranagar)', drop: 'Mysuru Palace', distanceKm: 145 },
    { id: 'jai-local', pickup: 'Jaipur Railway Station', drop: 'Amber Fort', distanceKm: 16 },
    { id: 'goi-pal', pickup: 'Goa Airport (GOI)', drop: 'Palolem Beach', distanceKm: 62 },
  ],
};
