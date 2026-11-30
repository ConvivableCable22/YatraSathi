/**
 * YatraSathi Local Experts Configuration
 */

export const EXPERTS_CONFIG = {
  categories: [
    'Travel Agents',
    'Local Taxi Operators',
    'Local Guides',
    'Tour Package Operators',
    'Homestay Hosts',
    'Visa/Documentation Helpers',
  ],
  cities: [
    'Jaipur',
    'New Delhi',
    'Mumbai',
    'Bengaluru',
    'Goa',
    'Kochi',
    'Udaipur',
    'Varanasi',
    'Leh',
    'Guwahati',
  ],
  languages: [
    'Hindi',
    'English',
    'Rajasthani',
    'Marathi',
    'Kannada',
    'Malayalam',
    'Konkani',
    'Bengali',
    'Assamese',
    'Ladakhi',
  ],
  reportReasons: [
    'Off-platform payment solicitation',
    'Misleading pricing or hidden fees',
    'Unresponsive or no-show',
    'Inappropriate behavior',
    'Fake credentials or listing',
  ],
  depositRatio: 0.25, // 25% booking deposit on quote acceptance
  storageKeys: {
    savedExperts: 'yatra_experts_saved_v1',
    requests: 'yatra_experts_requests_v1',
    quotes: 'yatra_experts_quotes_v1',
    messages: 'yatra_experts_messages_v1',
    reviews: 'yatra_experts_reviews_v1',
    reports: 'yatra_experts_reports_v1',
    customExperts: 'yatra_experts_custom_v1',
    partnerProfile: 'yatra_experts_partner_v1',
  },
};
