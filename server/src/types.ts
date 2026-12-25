export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartItemView {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartView {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItemView[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  item_count: number;
  estimated_eta_minutes: number | null;
}

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemView[];
  total_amount: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  created_at: string;
  updated_at: string;
}

export const CITY_COORDS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, defaultAddress: '12th Main, Indiranagar, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, defaultAddress: 'Linking Road, Bandra West, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, defaultAddress: 'Connaught Place, New Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, defaultAddress: 'Jubilee Hills, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, defaultAddress: 'T. Nagar, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, defaultAddress: 'Koregaon Park, Pune' },
};

export function normalizeCity(city?: string): string {
  if (!city) return 'Bengaluru';
  const cleaned = city.trim().toLowerCase();
  const aliases: Record<string, string> = {
    bangalore: 'Bengaluru',
    'new delhi': 'Delhi',
    bombay: 'Mumbai',
    madras: 'Chennai',
  };
  if (aliases[cleaned]) return aliases[cleaned];
  const match = Object.keys(CITY_COORDS).find((c) => c.toLowerCase() === cleaned);
  return match || 'Bengaluru';
}

export function normalizeDiet(diet?: string): DietType {
  const d = (diet || 'veg').toLowerCase().trim();
  if (d === 'jain') return 'jain';
  if (d === 'egg' || d === 'eggetarian') return 'eggetarian';
  if (d === 'nonveg' || d === 'non-veg' || d === 'non_veg') return 'nonveg';
  return 'veg';
}
