export const HOTELS_CONFIG = {
  cities: ['Jaipur', 'New Delhi', 'Mumbai', 'Bengaluru', 'Goa', 'Kochi', 'Udaipur', 'Varanasi'],
  amenities: ['Wi-Fi', 'Breakfast', 'Pool', 'Parking', 'Spa'],
  getGstRate(nightlyRateINR) {
    if (nightlyRateINR <= 1000) return 0;
    if (nightlyRateINR <= 7500) return 0.12;
    return 0.18;
  },
  maxNights: 30,
  maxRooms: 4,
  maxGuests: 8,
  freeCancelHoursBeforeCheckIn: 24,
};
