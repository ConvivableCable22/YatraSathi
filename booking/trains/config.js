/**
 * YatraSathi Train Booking Configuration
 */

export const TRAINS_CONFIG = {
  classes: [
    { id: 'SL', name: 'Sleeper (SL)', gstRate: 0, baseMult: 1, cancelFee: 120 },
    { id: '3A', name: 'AC 3 Tier (3A)', gstRate: 0.05, baseMult: 2.4, cancelFee: 180 },
    { id: '2A', name: 'AC 2 Tier (2A)', gstRate: 0.05, baseMult: 3.4, cancelFee: 200 },
    { id: '1A', name: 'AC First Class (1A)', gstRate: 0.05, baseMult: 5.5, cancelFee: 240 },
    { id: 'CC', name: 'AC Chair Car (CC)', gstRate: 0.05, baseMult: 1.9, cancelFee: 180 },
  ],
  quotas: [
    { id: 'GN', label: 'General (GN)', mult: 1 },
    { id: 'TQ', label: 'Tatkal (TQ)', mult: 1.3 },
    { id: 'LD', label: 'Ladies (LD)', mult: 1 },
    { id: 'SS', label: 'Senior Citizen (SS)', mult: 0.85 },
  ],
  berthPreferences: ['No Preference', 'Lower', 'Middle', 'Upper', 'Side Lower', 'Side Upper'],
  advanceBookingDays: 120,
  convenienceFeeINR: 35,
};
