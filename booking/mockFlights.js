/**
 * India-first Airport, Airline, and Flight Dataset (times in IST).
 */

export const AIRPORTS = [
  { code: 'DEL', city: 'New Delhi', name: 'Indira Gandhi International Airport', country: 'India', isInternational: false, terminal: 'T3' },
  { code: 'BOM', city: 'Mumbai', name: 'Chhatrapati Shivaji Maharaj International', country: 'India', isInternational: false, terminal: 'T2' },
  { code: 'BLR', city: 'Bengaluru', name: 'Kempegowda International Airport', country: 'India', isInternational: false, terminal: 'T2' },
  { code: 'HYD', city: 'Hyderabad', name: 'Rajiv Gandhi International Airport', country: 'India', isInternational: false, terminal: 'Main' },
  { code: 'MAA', city: 'Chennai', name: 'Chennai International Airport', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'CCU', city: 'Kolkata', name: 'Netaji Subhas Chandra Bose International', country: 'India', isInternational: false, terminal: 'T2' },
  { code: 'GOI', city: 'Goa', name: 'Dabolim Goa International Airport', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'COK', city: 'Kochi', name: 'Cochin International Airport', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'JAI', city: 'Jaipur', name: 'Jaipur International Airport', country: 'India', isInternational: false, terminal: 'T2' },
  { code: 'AMD', city: 'Ahmedabad', name: 'Sardar Vallabhbhai Patel International', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'PNQ', city: 'Pune', name: 'Pune International Airport', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'LKO', city: 'Lucknow', name: 'Chaudhary Charan Singh International', country: 'India', isInternational: false, terminal: 'T3' },
  { code: 'GAU', city: 'Guwahati', name: 'Lokpriya Gopinath Bordoloi International', country: 'India', isInternational: false, terminal: 'T1' },
  { code: 'DXB', city: 'Dubai', name: 'Dubai International Airport', country: 'UAE', isInternational: true, terminal: 'T3' },
  { code: 'SIN', city: 'Singapore', name: 'Changi Airport', country: 'Singapore', isInternational: true, terminal: 'T3' },
  { code: 'LHR', city: 'London', name: 'Heathrow Airport', country: 'United Kingdom', isInternational: true, terminal: 'T2' },
  { code: 'BKK', city: 'Bangkok', name: 'Suvarnabhumi Airport', country: 'Thailand', isInternational: true, terminal: 'Main' },
];

export const AIRLINES = {
  '6E': { code: '6E', name: 'IndiGo', short: 'IndiGo', badge: '6E' },
  AI: { code: 'AI', name: 'Air India', short: 'Air India', badge: 'AI' },
  IX: { code: 'IX', name: 'Air India Express', short: 'AI Express', badge: 'IX' },
  QP: { code: 'QP', name: 'Akasa Air', short: 'Akasa', badge: 'QP' },
  SG: { code: 'SG', name: 'SpiceJet', short: 'SpiceJet', badge: 'SG' },
  EK: { code: 'EK', name: 'Emirates', short: 'Emirates', badge: 'EK' },
  SQ: { code: 'SQ', name: 'Singapore Airlines', short: 'Singapore Air', badge: 'SQ' },
  BA: { code: 'BA', name: 'British Airways', short: 'British Airways', badge: 'BA' },
};

/**
 * 66 base flight schedules across domestic & international India-first corridors.
 * All departure/arrival times are in IST (UTC+05:30).
 */
export const BASE_FLIGHTS = [
  // DEL <-> BOM (10)
  { id: 'FL-DEL-BOM-1', flightNumber: '6E 2045', airlineCode: '6E', from: 'DEL', to: 'BOM', depTime: '06:15', arrTime: '08:25', durationMins: 130, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 4899, seatsLeft: 14, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-DEL-BOM-2', flightNumber: 'AI 887', airlineCode: 'AI', from: 'DEL', to: 'BOM', depTime: '07:00', arrTime: '09:15', durationMins: 135, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 5650, seatsLeft: 9, onTimePct: 89, amenities: ['Meals', 'USB'] },
  { id: 'FL-DEL-BOM-3', flightNumber: 'QP 1121', airlineCode: 'QP', from: 'DEL', to: 'BOM', depTime: '09:30', arrTime: '11:40', durationMins: 130, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 4590, seatsLeft: 6, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-DEL-BOM-4', flightNumber: 'SG 8701', airlineCode: 'SG', from: 'DEL', to: 'BOM', depTime: '13:20', arrTime: '15:35', durationMins: 135, stops: 0, aircraft: 'Boeing 737-800', baseFareINR: 4350, seatsLeft: 18, onTimePct: 84, amenities: [] },
  { id: 'FL-DEL-BOM-5', flightNumber: 'IX 1082', airlineCode: 'IX', from: 'DEL', to: 'BOM', depTime: '16:10', arrTime: '19:45', durationMins: 215, stops: 1, stopAirport: 'JAI', layoverMins: 55, aircraft: 'Boeing 737 MAX', baseFareINR: 3999, seatsLeft: 11, onTimePct: 86, amenities: [] },
  { id: 'FL-DEL-BOM-6', flightNumber: 'AI 665', airlineCode: 'AI', from: 'DEL', to: 'BOM', depTime: '20:15', arrTime: '22:30', durationMins: 135, stops: 0, aircraft: 'Boeing 787-8', baseFareINR: 6290, seatsLeft: 5, onTimePct: 91, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-BOM-DEL-1', flightNumber: '6E 5012', airlineCode: '6E', from: 'BOM', to: 'DEL', depTime: '06:45', arrTime: '08:55', durationMins: 130, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 4799, seatsLeft: 12, onTimePct: 93, amenities: ['USB'] },
  { id: 'FL-BOM-DEL-2', flightNumber: 'AI 864', airlineCode: 'AI', from: 'BOM', to: 'DEL', depTime: '11:10', arrTime: '13:25', durationMins: 135, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 5750, seatsLeft: 8, onTimePct: 88, amenities: ['Meals', 'USB'] },
  { id: 'FL-BOM-DEL-3', flightNumber: 'QP 1128', airlineCode: 'QP', from: 'BOM', to: 'DEL', depTime: '17:40', arrTime: '19:50', durationMins: 130, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 4690, seatsLeft: 4, onTimePct: 95, amenities: ['USB'] },
  { id: 'FL-BOM-DEL-4', flightNumber: 'SG 8154', airlineCode: 'SG', from: 'BOM', to: 'DEL', depTime: '21:30', arrTime: '23:45', durationMins: 135, stops: 0, aircraft: 'Boeing 737-800', baseFareINR: 4250, seatsLeft: 16, onTimePct: 83, amenities: [] },

  // DEL <-> BLR (8)
  { id: 'FL-DEL-BLR-1', flightNumber: '6E 2134', airlineCode: '6E', from: 'DEL', to: 'BLR', depTime: '05:50', arrTime: '08:40', durationMins: 170, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 5499, seatsLeft: 15, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-DEL-BLR-2', flightNumber: 'AI 504', airlineCode: 'AI', from: 'DEL', to: 'BLR', depTime: '09:45', arrTime: '12:40', durationMins: 175, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 6190, seatsLeft: 7, onTimePct: 89, amenities: ['Meals', 'USB'] },
  { id: 'FL-DEL-BLR-3', flightNumber: 'QP 1352', airlineCode: 'QP', from: 'DEL', to: 'BLR', depTime: '14:20', arrTime: '17:10', durationMins: 170, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 5190, seatsLeft: 10, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-DEL-BLR-4', flightNumber: 'IX 1240', airlineCode: 'IX', from: 'DEL', to: 'BLR', depTime: '18:05', arrTime: '22:15', durationMins: 250, stops: 1, stopAirport: 'HYD', layoverMins: 60, aircraft: 'Boeing 737 MAX', baseFareINR: 4490, seatsLeft: 9, onTimePct: 85, amenities: [] },
  { id: 'FL-BLR-DEL-1', flightNumber: '6E 2418', airlineCode: '6E', from: 'BLR', to: 'DEL', depTime: '07:15', arrTime: '10:05', durationMins: 170, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 5390, seatsLeft: 11, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-BLR-DEL-2', flightNumber: 'AI 808', airlineCode: 'AI', from: 'BLR', to: 'DEL', depTime: '13:30', arrTime: '16:25', durationMins: 175, stops: 0, aircraft: 'Boeing 787-8', baseFareINR: 6450, seatsLeft: 6, onTimePct: 90, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-BLR-DEL-3', flightNumber: 'QP 1359', airlineCode: 'QP', from: 'BLR', to: 'DEL', depTime: '19:10', arrTime: '22:00', durationMins: 170, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 5290, seatsLeft: 13, onTimePct: 93, amenities: ['USB'] },
  { id: 'FL-BLR-DEL-4', flightNumber: 'SG 136', airlineCode: 'SG', from: 'BLR', to: 'DEL', depTime: '21:45', arrTime: '00:35', nextDay: true, durationMins: 170, stops: 0, aircraft: 'Boeing 737-800', baseFareINR: 4650, seatsLeft: 17, onTimePct: 82, amenities: [] },

  // BOM <-> BLR (6)
  { id: 'FL-BOM-BLR-1', flightNumber: '6E 5384', airlineCode: '6E', from: 'BOM', to: 'BLR', depTime: '06:30', arrTime: '08:15', durationMins: 105, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3499, seatsLeft: 14, onTimePct: 93, amenities: ['USB'] },
  { id: 'FL-BOM-BLR-2', flightNumber: 'QP 1105', airlineCode: 'QP', from: 'BOM', to: 'BLR', depTime: '12:15', arrTime: '14:00', durationMins: 105, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 3299, seatsLeft: 8, onTimePct: 95, amenities: ['USB'] },
  { id: 'FL-BOM-BLR-3', flightNumber: 'AI 639', airlineCode: 'AI', from: 'BOM', to: 'BLR', depTime: '18:45', arrTime: '20:35', durationMins: 110, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 4190, seatsLeft: 5, onTimePct: 88, amenities: ['Meals', 'USB'] },
  { id: 'FL-BLR-BOM-1', flightNumber: '6E 5271', airlineCode: '6E', from: 'BLR', to: 'BOM', depTime: '08:45', arrTime: '10:30', durationMins: 105, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3590, seatsLeft: 12, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-BLR-BOM-2', flightNumber: 'QP 1108', airlineCode: 'QP', from: 'BLR', to: 'BOM', depTime: '15:20', arrTime: '17:05', durationMins: 105, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 3390, seatsLeft: 10, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-BLR-BOM-3', flightNumber: 'IX 1422', airlineCode: 'IX', from: 'BLR', to: 'BOM', depTime: '20:10', arrTime: '22:00', durationMins: 110, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 3150, seatsLeft: 16, onTimePct: 87, amenities: [] },

  // DEL <-> JAI & BOM <-> JAI (6)
  { id: 'FL-DEL-JAI-1', flightNumber: '6E 2071', airlineCode: '6E', from: 'DEL', to: 'JAI', depTime: '07:20', arrTime: '08:25', durationMins: 65, stops: 0, aircraft: 'ATR 72-600', baseFareINR: 2899, seatsLeft: 12, onTimePct: 91, amenities: [] },
  { id: 'FL-DEL-JAI-2', flightNumber: 'AI 491', airlineCode: 'AI', from: 'DEL', to: 'JAI', depTime: '16:45', arrTime: '17:50', durationMins: 65, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3450, seatsLeft: 7, onTimePct: 89, amenities: ['Meals'] },
  { id: 'FL-JAI-DEL-1', flightNumber: '6E 2072', airlineCode: '6E', from: 'JAI', to: 'DEL', depTime: '09:05', arrTime: '10:10', durationMins: 65, stops: 0, aircraft: 'ATR 72-600', baseFareINR: 2899, seatsLeft: 10, onTimePct: 92, amenities: [] },
  { id: 'FL-JAI-DEL-2', flightNumber: 'AI 492', airlineCode: 'AI', from: 'JAI', to: 'DEL', depTime: '18:30', arrTime: '19:35', durationMins: 65, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3390, seatsLeft: 9, onTimePct: 90, amenities: ['Meals'] },
  { id: 'FL-BOM-JAI-1', flightNumber: '6E 6129', airlineCode: '6E', from: 'BOM', to: 'JAI', depTime: '10:15', arrTime: '12:05', durationMins: 110, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 4290, seatsLeft: 11, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-JAI-BOM-1', flightNumber: 'QP 1412', airlineCode: 'QP', from: 'JAI', to: 'BOM', depTime: '19:20', arrTime: '21:10', durationMins: 110, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 4150, seatsLeft: 8, onTimePct: 94, amenities: ['USB'] },

  // BOM <-> GOI & DEL <-> GOI & BLR <-> GOI (6)
  { id: 'FL-BOM-GOI-1', flightNumber: '6E 5104', airlineCode: '6E', from: 'BOM', to: 'GOI', depTime: '08:10', arrTime: '09:25', durationMins: 75, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3199, seatsLeft: 15, onTimePct: 93, amenities: ['USB'] },
  { id: 'FL-BOM-GOI-2', flightNumber: 'QP 1181', airlineCode: 'QP', from: 'BOM', to: 'GOI', depTime: '15:40', arrTime: '16:55', durationMins: 75, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 2999, seatsLeft: 6, onTimePct: 95, amenities: ['USB'] },
  { id: 'FL-GOI-BOM-1', flightNumber: '6E 5105', airlineCode: '6E', from: 'GOI', to: 'BOM', depTime: '10:15', arrTime: '11:30', durationMins: 75, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3250, seatsLeft: 12, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-DEL-GOI-1', flightNumber: 'AI 883', airlineCode: 'AI', from: 'DEL', to: 'GOI', depTime: '11:30', arrTime: '14:05', durationMins: 155, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 5590, seatsLeft: 8, onTimePct: 89, amenities: ['Meals', 'USB'] },
  { id: 'FL-GOI-DEL-1', flightNumber: 'IX 1310', airlineCode: 'IX', from: 'GOI', to: 'DEL', depTime: '15:10', arrTime: '17:45', durationMins: 155, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 4990, seatsLeft: 10, onTimePct: 88, amenities: [] },
  { id: 'FL-BLR-GOI-1', flightNumber: '6E 6452', airlineCode: '6E', from: 'BLR', to: 'GOI', depTime: '17:20', arrTime: '18:35', durationMins: 75, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3099, seatsLeft: 13, onTimePct: 93, amenities: ['USB'] },

  // BLR <-> HYD, MAA <-> BLR, DEL <-> HYD, DEL <-> MAA (8)
  { id: 'FL-BLR-HYD-1', flightNumber: '6E 6192', airlineCode: '6E', from: 'BLR', to: 'HYD', depTime: '07:50', arrTime: '09:05', durationMins: 75, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 2950, seatsLeft: 14, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-HYD-BLR-1', flightNumber: 'QP 1230', airlineCode: 'QP', from: 'HYD', to: 'BLR', depTime: '18:10', arrTime: '19:25', durationMins: 75, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 2890, seatsLeft: 9, onTimePct: 95, amenities: ['USB'] },
  { id: 'FL-MAA-BLR-1', flightNumber: '6E 6311', airlineCode: '6E', from: 'MAA', to: 'BLR', depTime: '08:30', arrTime: '09:35', durationMins: 65, stops: 0, aircraft: 'ATR 72-600', baseFareINR: 2799, seatsLeft: 16, onTimePct: 92, amenities: [] },
  { id: 'FL-BLR-MAA-1', flightNumber: 'AI 515', airlineCode: 'AI', from: 'BLR', to: 'MAA', depTime: '16:15', arrTime: '17:20', durationMins: 65, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3150, seatsLeft: 11, onTimePct: 90, amenities: ['Meals'] },
  { id: 'FL-DEL-HYD-1', flightNumber: '6E 2093', airlineCode: '6E', from: 'DEL', to: 'HYD', depTime: '09:15', arrTime: '11:35', durationMins: 140, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 4990, seatsLeft: 10, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-HYD-DEL-1', flightNumber: 'AI 543', airlineCode: 'AI', from: 'HYD', to: 'DEL', depTime: '17:30', arrTime: '19:55', durationMins: 145, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 5390, seatsLeft: 7, onTimePct: 89, amenities: ['Meals', 'USB'] },
  { id: 'FL-DEL-MAA-1', flightNumber: '6E 2184', airlineCode: '6E', from: 'DEL', to: 'MAA', depTime: '10:40', arrTime: '13:30', durationMins: 170, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 5690, seatsLeft: 12, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-MAA-DEL-1', flightNumber: 'AI 539', airlineCode: 'AI', from: 'MAA', to: 'DEL', depTime: '19:05', arrTime: '22:00', durationMins: 175, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 5990, seatsLeft: 6, onTimePct: 88, amenities: ['Meals', 'USB'] },

  // CCU, COK, AMD, PNQ, LKO, GAU (12)
  { id: 'FL-DEL-CCU-1', flightNumber: '6E 2411', airlineCode: '6E', from: 'DEL', to: 'CCU', depTime: '07:45', arrTime: '10:05', durationMins: 140, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 4950, seatsLeft: 11, onTimePct: 90, amenities: ['USB'] },
  { id: 'FL-CCU-DEL-1', flightNumber: 'AI 763', airlineCode: 'AI', from: 'CCU', to: 'DEL', depTime: '16:50', arrTime: '19:15', durationMins: 145, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 5450, seatsLeft: 8, onTimePct: 88, amenities: ['Meals', 'USB'] },
  { id: 'FL-CCU-GAU-1', flightNumber: '6E 6742', airlineCode: '6E', from: 'CCU', to: 'GAU', depTime: '11:20', arrTime: '12:40', durationMins: 80, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 3190, seatsLeft: 14, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-GAU-CCU-1', flightNumber: 'IX 1581', airlineCode: 'IX', from: 'GAU', to: 'CCU', depTime: '14:15', arrTime: '15:35', durationMins: 80, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 2990, seatsLeft: 9, onTimePct: 87, amenities: [] },
  { id: 'FL-DEL-COK-1', flightNumber: 'AI 467', airlineCode: 'AI', from: 'DEL', to: 'COK', depTime: '08:55', arrTime: '12:15', durationMins: 200, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 6290, seatsLeft: 7, onTimePct: 89, amenities: ['Meals', 'USB'] },
  { id: 'FL-COK-DEL-1', flightNumber: '6E 2314', airlineCode: '6E', from: 'COK', to: 'DEL', depTime: '14:40', arrTime: '17:55', durationMins: 195, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 5890, seatsLeft: 10, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-BOM-AMD-1', flightNumber: '6E 5032', airlineCode: '6E', from: 'BOM', to: 'AMD', depTime: '07:10', arrTime: '08:25', durationMins: 75, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 2890, seatsLeft: 15, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-AMD-BOM-1', flightNumber: 'QP 1192', airlineCode: 'QP', from: 'AMD', to: 'BOM', depTime: '20:00', arrTime: '21:15', durationMins: 75, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 2790, seatsLeft: 11, onTimePct: 95, amenities: ['USB'] },
  { id: 'FL-BOM-PNQ-1', flightNumber: '6E 5391', airlineCode: '6E', from: 'BOM', to: 'PNQ', depTime: '09:40', arrTime: '10:35', durationMins: 55, stops: 0, aircraft: 'ATR 72-600', baseFareINR: 2499, seatsLeft: 18, onTimePct: 93, amenities: [] },
  { id: 'FL-PNQ-DEL-1', flightNumber: 'QP 1604', airlineCode: 'QP', from: 'PNQ', to: 'DEL', depTime: '13:15', arrTime: '15:25', durationMins: 130, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 4690, seatsLeft: 9, onTimePct: 94, amenities: ['USB'] },
  { id: 'FL-DEL-LKO-1', flightNumber: '6E 2108', airlineCode: '6E', from: 'DEL', to: 'LKO', depTime: '06:55', arrTime: '08:05', durationMins: 70, stops: 0, aircraft: 'Airbus A320neo', baseFareINR: 2950, seatsLeft: 13, onTimePct: 92, amenities: ['USB'] },
  { id: 'FL-LKO-DEL-1', flightNumber: 'IX 1109', airlineCode: 'IX', from: 'LKO', to: 'DEL', depTime: '19:45', arrTime: '20:55', durationMins: 70, stops: 0, aircraft: 'Boeing 737 MAX', baseFareINR: 2850, seatsLeft: 10, onTimePct: 88, amenities: [] },

  // International India-first (DEL/BOM/BLR <-> DXB, SIN, LHR, BKK) (10)
  { id: 'FL-DEL-DXB-1', flightNumber: 'EK 511', airlineCode: 'EK', from: 'DEL', to: 'DXB', depTime: '10:55', arrTime: '14:30', durationMins: 215, stops: 0, aircraft: 'Boeing 777-300ER', baseFareINR: 16890, seatsLeft: 9, onTimePct: 95, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-DEL-DXB-2', flightNumber: '6E 1463', airlineCode: '6E', from: 'DEL', to: 'DXB', depTime: '20:30', arrTime: '00:15', nextDay: true, durationMins: 225, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 13490, seatsLeft: 12, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-DXB-DEL-1', flightNumber: 'EK 512', airlineCode: 'EK', from: 'DXB', to: 'DEL', depTime: '16:15', arrTime: '19:35', durationMins: 200, stops: 0, aircraft: 'Boeing 777-300ER', baseFareINR: 16490, seatsLeft: 8, onTimePct: 94, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-BOM-SIN-1', flightNumber: 'SQ 423', airlineCode: 'SQ', from: 'BOM', to: 'SIN', depTime: '11:45', arrTime: '17:25', durationMins: 340, stops: 0, aircraft: 'Airbus A350-900', baseFareINR: 22490, seatsLeft: 6, onTimePct: 96, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-SIN-BOM-1', flightNumber: 'SQ 424', airlineCode: 'SQ', from: 'SIN', to: 'BOM', depTime: '19:00', arrTime: '00:25', nextDay: true, durationMins: 325, stops: 0, aircraft: 'Airbus A350-900', baseFareINR: 21990, seatsLeft: 7, onTimePct: 96, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-BLR-SIN-1', flightNumber: '6E 1005', airlineCode: '6E', from: 'BLR', to: 'SIN', depTime: '22:15', arrTime: '03:05', nextDay: true, durationMins: 290, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 14890, seatsLeft: 11, onTimePct: 91, amenities: ['USB'] },
  { id: 'FL-DEL-LHR-1', flightNumber: 'BA 256', airlineCode: 'BA', from: 'DEL', to: 'LHR', depTime: '13:45', arrTime: '23:10', durationMins: 565, stops: 0, aircraft: 'Boeing 787-9', baseFareINR: 44900, seatsLeft: 5, onTimePct: 92, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-DEL-LHR-2', flightNumber: 'AI 161', airlineCode: 'AI', from: 'DEL', to: 'LHR', depTime: '02:45', arrTime: '12:20', durationMins: 575, stops: 0, aircraft: 'Airbus A350-900', baseFareINR: 41500, seatsLeft: 8, onTimePct: 90, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-LHR-DEL-1', flightNumber: 'BA 257', airlineCode: 'BA', from: 'LHR', to: 'DEL', depTime: '15:20', arrTime: '00:10', nextDay: true, durationMins: 530, stops: 0, aircraft: 'Boeing 787-9', baseFareINR: 43800, seatsLeft: 7, onTimePct: 93, amenities: ['Meals', 'Wi-Fi', 'USB'] },
  { id: 'FL-BOM-BKK-1', flightNumber: 'AI 330', airlineCode: 'AI', from: 'BOM', to: 'BKK', depTime: '01:20', arrTime: '05:55', durationMins: 275, stops: 0, aircraft: 'Airbus A321neo', baseFareINR: 15290, seatsLeft: 10, onTimePct: 90, amenities: ['Meals', 'USB'] },
];
