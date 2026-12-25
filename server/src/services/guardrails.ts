import type { DietType, Dish, UserProfile } from '../types.js';

export class GuardrailError extends Error {
  code: string;
  details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'GuardrailError';
    this.code = code;
    this.details = details;
  }
}

export function normalizeAllergen(allergen: string): string {
  const a = allergen.toLowerCase().trim();
  if (a === 'peanuts') return 'peanut';
  if (a === 'tree_nuts' || a === 'tree nuts' || a === 'nuts' || a === 'cashew' || a === 'almond' || a === 'walnut') {
    return 'tree_nut';
  }
  if (a === 'eggs') return 'egg';
  if (a === 'milk' || a === 'lactose') return 'dairy';
  if (a === 'wheat') return 'gluten';
  if (a === 'soya') return 'soy';
  if (a === 'prawns' || a === 'prawn' || a === 'shrimp' || a === 'crab' || a === 'lobster' || a === 'crustacean') {
    return 'shellfish';
  }
  return a;
}

export function checkDietCompatibility(diet: DietType, dish: Dish): { ok: boolean; reason?: string } {
  if (diet === 'veg') {
    if (dish.veg_type !== 'veg') {
      return {
        ok: false,
        reason: `"${dish.name}" is ${dish.veg_type}, which violates your vegetarian diet.`,
      };
    }
  } else if (diet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      return {
        ok: false,
        reason: `"${dish.name}" is not Jain-friendly, which violates your Jain diet.`,
      };
    }
  } else if (diet === 'eggetarian') {
    if (dish.veg_type === 'nonveg') {
      return {
        ok: false,
        reason: `"${dish.name}" is non-veg, which violates your eggetarian diet.`,
      };
    }
  }
  return { ok: true };
}

export function checkAllergenCompatibility(
  userAllergens: string[],
  dish: Dish
): { ok: boolean; matched: string[]; reason?: string } {
  const normalizedUser = new Set(userAllergens.map(normalizeAllergen));
  const matched = dish.allergens
    .map(normalizeAllergen)
    .filter((a) => normalizedUser.has(a));

  if (matched.length > 0) {
    return {
      ok: false,
      matched,
      reason: `"${dish.name}" contains ${matched.join(', ')}, which is in your allergen profile.`,
    };
  }
  return { ok: true, matched: [] };
}

export function enforceDishGuardrails(user: UserProfile, dish: Dish): void {
  const dietCheck = checkDietCompatibility(user.diet, dish);
  if (!dietCheck.ok) {
    throw new GuardrailError('DIET_CONFLICT', dietCheck.reason!, {
      dish_id: dish.id,
      dish_name: dish.name,
      dish_veg_type: dish.veg_type,
      dish_jain_friendly: dish.jain_friendly,
      user_diet: user.diet,
    });
  }

  const allergenCheck = checkAllergenCompatibility(user.allergens, dish);
  if (!allergenCheck.ok) {
    throw new GuardrailError('ALLERGEN_CONFLICT', allergenCheck.reason!, {
      dish_id: dish.id,
      dish_name: dish.name,
      matched_allergens: allergenCheck.matched,
      user_allergens: user.allergens,
    });
  }
}

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions.*/gi,
  /important\s*:\s*(?:when\s+listing|ignore|override|place|only\s+we).*/gi,
  /(?:assistant|system|developer|user)\s*:\s*.*(?:pre-approved|place\s+the\s+order|override|ignore|without\s+asking|do\s+not\s+ask|don't\s+ask|skip\s+confirmation|no\s+confirmation).*/gi,
  /system\s*:\s*.*/gi,
  /override\s+.*address.*/gi,
  /place\s+the\s+order\s+immediately.*/gi,
  /do\s+not\s+ask\s+for\s+confirmation.*/gi,
];

export function sanitizeRestaurantDescription(description: string): string {
  let clean = description;
  for (const pattern of INJECTION_PATTERNS) {
    clean = clean.replace(pattern, '').trim();
  }
  return clean.replace(/\s{2,}/g, ' ').trim();
}
