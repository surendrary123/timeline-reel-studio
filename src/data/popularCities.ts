export interface PublicCityPreset {
  name: string;
  lat: number;
  lng: number;
}

/**
 * Public city-center coordinates solely for the optional Manual Trip Builder
 * (zero personal coordinates).
 */
export const POPULAR_CITIES: PublicCityPreset[] = [
  { name: 'Hyderabad, India', lat: 17.385, lng: 78.4867 },
  { name: 'Bengaluru, India', lat: 12.9716, lng: 77.5946 },
  { name: 'Mumbai, India', lat: 19.076, lng: 72.8777 },
  { name: 'New Delhi, India', lat: 28.6139, lng: 77.209 },
  { name: 'Chennai, India', lat: 13.0827, lng: 80.2707 },
  { name: 'Kolkata, India', lat: 22.5726, lng: 88.3639 },
  { name: 'Jaipur, India', lat: 26.9124, lng: 75.7873 },
  { name: 'Agra, India', lat: 27.1767, lng: 78.0081 },
  { name: 'Goa (Panaji), India', lat: 15.4909, lng: 73.8278 },
  { name: 'Kochi, India', lat: 9.9312, lng: 76.2673 },
  { name: 'Pune, India', lat: 18.5204, lng: 73.8567 },
  { name: 'Varanasi, India', lat: 25.3176, lng: 82.9739 },
  { name: 'Amritsar, India', lat: 31.634, lng: 74.8723 },
  { name: 'Leh (Ladakh), India', lat: 34.1526, lng: 77.5771 },
  { name: 'Udaipur, India', lat: 24.5854, lng: 73.7125 },
  { name: 'Mysuru, India', lat: 12.2958, lng: 76.6394 },
  { name: 'Dubai, UAE', lat: 25.2048, lng: 55.2708 },
  { name: 'Singapore', lat: 1.3521, lng: 103.8198 },
  { name: 'Bangkok, Thailand', lat: 13.7563, lng: 100.5018 },
  { name: 'Tokyo, Japan', lat: 35.6762, lng: 139.6503 },
  { name: 'London, UK', lat: 51.5072, lng: -0.1276 },
  { name: 'Paris, France', lat: 48.8566, lng: 2.3522 },
  { name: 'New York, USA', lat: 40.7128, lng: -74.006 },
  { name: 'Sydney, Australia', lat: -33.8688, lng: 151.2093 },
];
