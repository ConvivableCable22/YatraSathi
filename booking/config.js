/**
 * YatraSathi Flight Booking Configuration
 * Centralizes currency, locale, fare tiers, GST/taxes, promo codes,
 * extras, and storage keys for easy swapping to Cloudflare Workers + D1.
 */

export const BOOKING_CONFIG = {
  currency: 'INR',
  locale: 'en-IN',
  timezoneLabel: 'IST',
  holdDurationSeconds: 15 * 60, // 15-minute fare hold
  gstRates: {
    Economy: 0.05,
    'Premium Economy': 0.05,
    Business: 0.12,
    First: 0.12,
  },
  cabinMultipliers: {
    Economy: 1,
    'Premium Economy': 1.45,
    Business: 2.35,
    First: 3.4,
  },
  fees: {
    airportFeePerPaxINR: 349, // UDF + PSF
    convenienceFeePerBookingINR: 249,
  },
  fareTiers: [
    {
      id: 'basic',
      name: 'Saver',
      tagline: 'Lightest fare for fixed plans',
      multiplier: 1,
      cabinBag: '7 kg',
      checkInBag: '15 kg',
      seatRule: 'Paid seat selection',
      changeFee: '₹3,000 + fare diff',
      cancelFee: '₹3,500',
      refundRatio: 0.35,
      mealRule: 'Buy on board',
    },
    {
      id: 'standard',
      name: 'Standard',
      tagline: 'Balanced flexibility & value',
      multiplier: 1.18,
      recommended: true,
      cabinBag: '7 kg',
      checkInBag: '20 kg',
      seatRule: 'Standard seats free',
      changeFee: '₹1,500 + fare diff',
      cancelFee: '₹2,000',
      refundRatio: 0.65,
      mealRule: 'Complimentary snack',
    },
    {
      id: 'flex',
      name: 'Flexi Plus',
      tagline: 'Free changes & priority perks',
      multiplier: 1.38,
      cabinBag: '10 kg',
      checkInBag: '25 kg',
      seatRule: 'All seats included',
      changeFee: 'Zero change fee',
      cancelFee: '₹500 flat',
      refundRatio: 0.9,
      mealRule: 'Hot meal & beverage',
    },
  ],
  extras: {
    baggage: [
      { id: 'none', label: 'Included allowance only', price: 0 },
      { id: 'bag5', label: '+5 kg Extra Check-in', price: 950 },
      { id: 'bag10', label: '+10 kg Extra Check-in', price: 1750 },
      { id: 'bag15', label: '+15 kg Extra Check-in', price: 2400 },
    ],
    meals: [
      { id: 'none', label: 'No pre-booked meal', price: 0 },
      { id: 'veg', label: 'Regional Veg Thali', price: 350 },
      { id: 'nonveg', label: 'Spiced Chicken Biryani Combo', price: 450 },
      { id: 'jain', label: 'Jain Meal + Masala Chai', price: 380 },
    ],
    insurance: {
      id: 'yatra_shield',
      label: 'YatraShield Travel Protection (delay, medical & baggage)',
      pricePerPax: 249,
    },
  },
  promoCodes: {
    YATRA10: {
      code: 'YATRA10',
      type: 'percent',
      value: 10,
      maxDiscount: 1500,
      minSubtotal: 2000,
      label: '10% off up to ₹1,500',
    },
    FLYINDIA: {
      code: 'FLYINDIA',
      type: 'flat',
      value: 500,
      minSubtotal: 3000,
      label: '₹500 off on bookings ₹3,000+',
    },
    SATHIFIRST: {
      code: 'SATHIFIRST',
      type: 'flat',
      value: 750,
      minSubtotal: 4500,
      label: '₹750 off first flight',
    },
  },
  netBankingBanks: [
    'HDFC Bank',
    'ICICI Bank',
    'State Bank of India',
    'Axis Bank',
    'Kotak Mahindra Bank',
    'IndusInd Bank',
    'Punjab National Bank',
  ],
  storageKeys: {
    bookings: 'yatra_flight_bookings_v1',
    travellers: 'yatra_flight_travellers_v1',
    alerts: 'yatra_flight_alerts_v1',
    wallet: 'yatra_flight_wallet_v1',
    recentSearches: 'yatra_flight_recent_searches_v1',
  },
  defaultWalletBalanceINR: 15000,
};
