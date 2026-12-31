/**
 * LocationController.js
 * Provides fast India-scoped location, city, and area/locality autocomplete.
 * Uses Photon (OpenStreetMap geocoder with osm_tag=place) with fallback to Nominatim & curated hubs.
 */

const locationCache = new Map();
const inflightRequests = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes cache
const MAX_CACHE_ENTRIES = 2000;

// Curated top Indian tech & metro hubs for default display
const DEFAULT_TOP_LOCATIONS = [
  { label: "Bangalore / Bengaluru", value: "Bangalore", mainText: "Bangalore / Bengaluru", subText: "Karnataka, India", city: "Bangalore", state: "Karnataka", country: "India", isTop: true },
  { label: "Chennai", value: "Chennai", mainText: "Chennai", subText: "Tamil Nadu, India", city: "Chennai", state: "Tamil Nadu", country: "India", isTop: true },
  { label: "Hyderabad / Secunderabad", value: "Hyderabad", mainText: "Hyderabad / Secunderabad", subText: "Telangana, India", city: "Hyderabad", state: "Telangana", country: "India", isTop: true },
  { label: "Mumbai (All Areas)", value: "Mumbai", mainText: "Mumbai (All Areas)", subText: "Maharashtra, India", city: "Mumbai", state: "Maharashtra", country: "India", isTop: true },
  { label: "Delhi / NCR", value: "Delhi", mainText: "Delhi / NCR", subText: "India", city: "Delhi", state: "Delhi", country: "India", isTop: true },
  { label: "Noida", value: "Noida", mainText: "Noida", subText: "Uttar Pradesh, India", city: "Noida", state: "Uttar Pradesh", country: "India", isTop: true },
  { label: "Gurgaon / Gurugram", value: "Gurgaon", mainText: "Gurgaon / Gurugram", subText: "Haryana, India", city: "Gurgaon", state: "Haryana", country: "India", isTop: true },
  { label: "Pune", value: "Pune", mainText: "Pune", subText: "Maharashtra, India", city: "Pune", state: "Maharashtra", country: "India", isTop: true },
  { label: "Kochi", value: "Kochi", mainText: "Kochi", subText: "Kerala, India", city: "Kochi", state: "Kerala", country: "India", isTop: true },
  { label: "Coimbatore", value: "Coimbatore", mainText: "Coimbatore", subText: "Tamil Nadu, India", city: "Coimbatore", state: "Tamil Nadu", country: "India", isTop: true },
  { label: "Kolkata", value: "Kolkata", mainText: "Kolkata", subText: "West Bengal, India", city: "Kolkata", state: "West Bengal", country: "India", isTop: true },
  { label: "Ahmedabad", value: "Ahmedabad", mainText: "Ahmedabad", subText: "Gujarat, India", city: "Ahmedabad", state: "Gujarat", country: "India", isTop: true },
  { label: "Chandigarh", value: "Chandigarh", mainText: "Chandigarh", subText: "Punjab / Haryana, India", city: "Chandigarh", state: "Chandigarh", country: "India", isTop: true },
  { label: "Trivandrum", value: "Trivandrum", mainText: "Trivandrum", subText: "Kerala, India", city: "Thiruvananthapuram", state: "Kerala", country: "India", isTop: true }
];

// Comprehensive Indian cities list (A–Z) for fast 1-letter prefix autocomplete across all search areas
const INDIAN_CITIES_AZ = [
  "Ahmedabad", "Agra", "Ajmer", "Aligarh", "Allahabad", "Amritsar", "Aurangabad", "Ambala", "Alwar", "Anantapur",
  "Bengaluru", "Bangalore", "Bhopal", "Bhubaneswar", "Bareilly", "Belgaum", "Bhavnagar", "Bhilai", "Bhiwandi", "Bikaner", "Bilaspur", "Bokaro",
  "Chennai", "Coimbatore", "Chandigarh", "Cuttack", "Calicut", "Cochin", "Chhattisgarh",
  "Delhi", "Delhi / NCR", "Dehradun", "Durgapur", "Dhanbad", "Dharwad", "Dindigul", "Davanagere", "Darbhanga", "Dewas", "Durg",
  "Ernakulam", "Erode", "Eluru", "Etawah",
  "Faridabad", "Firozabad", "Farrukhabad",
  "Gurgaon", "Gurugram", "Ghaziabad", "Guwahati", "Gwalior", "Guntur", "Gorakhpur", "Gandhinagar", "Gulbarga", "Goa",
  "Hyderabad", "Hubli", "Hubballi", "Howrah", "Haridwar", "Hisar", "Hosur", "Haldwani",
  "Indore", "Imphal", "Itanagar", "Ichalkaranji",
  "Jaipur", "Jalandhar", "Jodhpur", "Jamshedpur", "Jabalpur", "Jammu", "Jhansi", "Jamnagar", "Junagadh",
  "Kolkata", "Kochi", "Kanpur", "Kurnool", "Kota", "Kolhapur", "Kozhikode", "Kakinada", "Kalyan", "Karur", "Karimnagar",
  "Lucknow", "Ludhiana", "Latur",
  "Mumbai", "Madurai", "Mysore", "Mysuru", "Mangalore", "Mangaluru", "Meerut", "Moradabad", "Muzaffarpur", "Malegaon", "Mathura", "Mohali",
  "Noida", "Nagpur", "Nashik", "Navi Mumbai", "Nellore", "Nizamabad", "Nagercoil", "Nanded", "Navsari", "Nadiad",
  "Ongole", "Ooty", "Osmanabad",
  "Pune", "Patna", "Puducherry", "Pondicherry", "Pimpri-Chinchwad", "Panipat", "Patiala", "Panaji", "Porbandar", "Palakkad",
  "Raipur", "Rajkot", "Ranchi", "Rourkela", "Rohtak", "Ratlam", "Rajahmundry", "Rewa", "Remote",
  "Surat", "Salem", "Siliguri", "Solapur", "Srinagar", "Shimla", "Saharanpur", "Sagar", "Satna", "Shivamogga", "Sangli", "Sonipat",
  "Thiruvananthapuram", "Trivandrum", "Trichy", "Tiruchirappalli", "Tiruppur", "Tirunelveli", "Thane", "Thrissur", "Tumkur", "Tirupati", "Thanjavur",
  "Udaipur", "Ujjain", "Ulhasnagar", "Unnao",
  "Vadodara", "Varanasi", "Vijayawada", "Visakhapatnam", "Vellore", "Vasai-Virar", "Vapi",
  "Warangal", "Work from Home", "Wardha",
  "Yamunanagar", "Yavatmal", "Yadgir", "Yemmiganur", "Yerraguntla", "Yellandu", "Yercaud", "Yanam",
  "Zirakpur"
];

function getPrefixCities(q) {
  const qLower = String(q || "").trim().toLowerCase();
  if (!qLower) return [];
  const matches = INDIAN_CITIES_AZ.filter((c) => c.toLowerCase().startsWith(qLower));
  return matches.slice(0, 15).map((name) => ({
    label: name,
    value: name,
    name,
    mainText: name,
    subText: "India",
    city: name,
    state: "",
    country: "India",
  }));
}

const PLACE_TYPES = new Set([
  'city', 'town', 'village', 'suburb', 'neighbourhood', 'locality',
  'quarter', 'city_district', 'borough', 'hamlet', 'district', 'county', 'state', 'province'
]);

const CITY_RANK = {
  suburb: 1,
  neighbourhood: 1,
  locality: 1,
  quarter: 1,
  city_district: 2,
  borough: 2,
  town: 2,
  city: 2,
  village: 3,
  hamlet: 3,
  district: 4,
  county: 4,
  state: 5,
  province: 5,
};

function isIndianLocation(country = "", countryCode = "") {
  const cc = String(countryCode || "").trim().toUpperCase();
  const c = String(country || "").trim().toLowerCase();
  return cc === "IN" || c === "india";
}

function normalizeCityName(city = "") {
  return String(city || "")
    .replace(/\b(rural|urban|district|suburban|division|taluk|tehsil)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanPostalAreaName(name = "", city = "") {
  let cleaned = String(name || "").trim();
  if (city) {
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(`\\s*\\(${escaped}\\)\\s*$`, "i"), "").trim();
  }
  cleaned = cleaned
    .replace(/\s*\([^)]*\)\s*$/i, "")
    .replace(/\s+(S\.?O\.?|B\.?O\.?|H\.?O\.?|P\.?O\.?|R\.?S\.?)$/i, "")
    .replace(/\s+(Industrial\s+Estate|Ind\.?\s*Estate|North|South|East|West|Central|Extn\.?|Extension|Annex|Annexe|Camp|Depot|Sector|Bazaar|Bazar)$/i, "")
    .replace(/\s+-\s*\d+$/i, "")
    .trim();
  return cleaned;
}

async function queryPostalOffices(searchText, { targetCity = "", targetState = "", timeoutMs = 2500 } = {}) {
  if (!searchText || searchText.length < 3) return [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://api.postalpincode.in/postoffice/${encodeURIComponent(searchText)}`;
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return [];
    const json = await resp.json();
    const list = json?.[0]?.PostOffice || [];
    if (!Array.isArray(list) || list.length === 0) return [];

    const qLower = searchText.toLowerCase().trim();
    const cityLower = normalizeCityName(targetCity).toLowerCase();
    const stateLower = targetState.toLowerCase().trim();
    const out = [];
    const seen = new Set();

    for (const po of list) {
      const poState = String(po.State || "").trim();
      const poDistrict = String(po.District || "").trim();
      if (stateLower && poState && !poState.toLowerCase().includes(stateLower) && !stateLower.includes(poState.toLowerCase())) {
        continue;
      }
      if (cityLower && poDistrict) {
        const dLower = poDistrict.toLowerCase();
        const isSameCity = dLower.includes(cityLower) || cityLower.includes(dLower);
        if (!isSameCity && stateLower && !poState.toLowerCase().includes(stateLower)) {
          continue;
        }
        if (!isSameCity) continue;
      }

      const rawName = String(po.Name || "").trim();
      const cleaned = cleanPostalAreaName(rawName, targetCity);
      const candidates = [cleaned];
      if (rawName && rawName.toLowerCase() !== cleaned.toLowerCase() && !/\b(S\.?O|B\.?O|H\.?O|P\.?O)\b\.?$/i.test(rawName)) {
        candidates.push(rawName);
      }

      for (const candidate of candidates) {
        const key = candidate.toLowerCase();
        if (!candidate || !key.includes(qLower) || seen.has(key)) continue;
        seen.add(key);
        const cityOut = poDistrict || normalizeCityName(targetCity);
        const fullLabel = [candidate, cityOut, poState, "India"].filter(Boolean).join(", ");
        out.push({
          label: fullLabel,
          value: fullLabel,
          name: candidate,
          mainText: cityOut ? `${candidate}, ${cityOut}` : candidate,
          subText: [poState, "India"].filter(Boolean).join(", "),
          city: cityOut,
          state: poState,
          country: "India",
          postcode: po.Pincode ? String(po.Pincode).trim() : "",
          type: "locality",
          isPlace: true,
        });
      }
    }
    return out;
  } catch (err) {
    console.warn("Postal office lookup failed or timed out:", err.message);
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function scoreNameMatch(name = "", qLower = "") {
  if (!qLower) return 0;
  const n = name.toLowerCase().trim();
  if (n === qLower) return 120;
  if (n.startsWith(qLower)) return 85;
  if (n.split(/[\s\-/]+/).some((w) => w.startsWith(qLower))) return 55;
  if (n.includes(qLower)) return 30;
  return -1;
}

function parsePhotonFeatures(features, { targetQuery = "", targetCity = "", targetState = "" } = {}) {
  if (!Array.isArray(features)) return [];

  const qLower = targetQuery.toLowerCase().trim();
  const cityLower = normalizeCityName(targetCity).toLowerCase();
  const stateLower = targetState.toLowerCase().trim();
  const parsed = [];

  for (const f of features) {
    const p = f.properties;
    if (!p || !p.name) continue;
    if (!isIndianLocation(p.country, p.countrycode)) continue;
    if (p.osm_value === "country") continue;

    const isPlace = PLACE_TYPES.has(p.osm_value);
    if (!isPlace) continue;

    const rawName = String(p.name).trim();
    const cityVal = p.city || p.county || p.district || "";
    const state = p.state || "";
    const country = p.country || "India";
    const postcode = p.postcode ? String(p.postcode).trim() : "";

    if (stateLower && state && !state.toLowerCase().includes(stateLower) && !stateLower.includes(state.toLowerCase())) {
      continue;
    }

    // If Photon matched via p.city/sub-district (e.g. name="Teynampet", city="Guindy" for query "guin"),
    // emit "Guindy" itself instead of returning unrelated "Teynampet".
    const nameMatch = scoreNameMatch(rawName, qLower);
    const cityFieldMatch = targetCity && qLower && cityVal ? scoreNameMatch(cityVal, qLower) : -1;

    const candidates = [];
    if (!qLower || nameMatch >= 0) {
      candidates.push({ name: rawName, matchScore: Math.max(0, nameMatch), postcode });
    }
    if (targetCity && qLower && cityFieldMatch >= 0 && cityVal.toLowerCase() !== rawName.toLowerCase() && cityVal.toLowerCase() !== cityLower) {
      candidates.push({ name: cityVal, matchScore: cityFieldMatch, postcode: "" });
    }

    for (const cand of candidates) {
      const name = cand.name;
      const city = cityVal && cityVal.toLowerCase() !== name.toLowerCase() ? cityVal : (targetCity ? normalizeCityName(targetCity) : null);
      const mainText = city && !name.toLowerCase().includes(city.toLowerCase())
        ? `${name}, ${city}`
        : name;
      const subParts = [];
      if (state && state.toLowerCase() !== name.toLowerCase()) subParts.push(state);
      if (country) subParts.push(country);

      const fullParts = [name];
      if (city && !fullParts.some((x) => x.toLowerCase() === city.toLowerCase())) fullParts.push(city);
      if (state && !fullParts.some((x) => x.toLowerCase() === state.toLowerCase())) fullParts.push(state);
      if (country && !fullParts.some((x) => x.toLowerCase() === country.toLowerCase())) fullParts.push(country);
      const fullLabel = fullParts.join(", ");

      let score = cand.matchScore;
      if (cityLower && (cityVal.toLowerCase().includes(cityLower) || String(p.county || "").toLowerCase().includes(cityLower))) {
        score += 35;
      }
      if (stateLower && state.toLowerCase().includes(stateLower)) {
        score += 20;
      }
      const typeRank = CITY_RANK[p.osm_value] || 4;
      score += targetCity ? (6 - typeRank) * 4 : (typeRank === 2 ? 12 : 4);
      if (cand.postcode) score += 3;

      parsed.push({
        label: fullLabel,
        value: fullLabel,
        name,
        mainText,
        subText: subParts.join(", ") || country,
        city: city || name,
        state,
        country,
        postcode: cand.postcode,
        type: p.osm_value || "location",
        isPlace: true,
        _score: score,
      });
    }
  }

  parsed.sort((a, b) => b._score - a._score);

  const seen = new Set();
  const deduped = [];
  for (const item of parsed) {
    const key = targetCity
      ? `${item.name.toLowerCase()}|${item.state.toLowerCase()}`
      : item.value.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      const { _score, ...clean } = item;
      deduped.push(clean);
    }
  }

  return deduped.slice(0, 20);
}

async function queryPhoton(searchText, { limit = 20, timeoutMs = 2800 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(searchText)}&lang=en&lat=20.5937&lon=78.9629&bbox=68.1,6.5,97.4,35.7&osm_tag=place&limit=${limit}`;
    const response = await fetch(photonUrl, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data.features) ? data.features : [];
  } catch (err) {
    console.warn("Photon search failed or timed out:", err.message);
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function queryNominatim(searchText, { state = "", timeoutMs = 3000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(searchText)}&countrycodes=in&format=json&addressdetails=1&limit=12`;
    const response = await fetch(nominatimUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "CareerFast-JobPortal/1.0 (contact@careerfast.in)",
        Accept: "application/json",
      },
    });
    if (!response.ok) return [];
    const data = await response.json();
    if (!Array.isArray(data)) return [];
    const stateLower = state.toLowerCase().trim();

    return data
      .filter((item) => {
        if (!isIndianLocation(item.address?.country, item.address?.country_code)) return false;
        const isGeoPlace = item.class === "place" || item.class === "boundary";
        if (!isGeoPlace || item.type === "country") return false;
        if (stateLower && item.address?.state && !item.address.state.toLowerCase().includes(stateLower)) {
          return false;
        }
        return true;
      })
      .map((item) => {
        const addr = item.address || {};
        const name = item.name || addr.suburb || addr.neighbourhood || addr.city || addr.town || addr.village || item.display_name.split(",")[0];
        const city = addr.city || addr.town || addr.village || addr.state_district || addr.county || "";
        const st = addr.state || "";
        const country = addr.country || "India";
        const postcode = addr.postcode ? String(addr.postcode).trim() : "";

        const fullParts = [name];
        if (city && city.toLowerCase() !== name.toLowerCase()) fullParts.push(city);
        if (st && st.toLowerCase() !== name.toLowerCase()) fullParts.push(st);
        if (country && country.toLowerCase() !== name.toLowerCase()) fullParts.push(country);
        const fullLabel = fullParts.join(", ");

        return {
          label: fullLabel,
          value: fullLabel,
          name,
          mainText: name,
          subText: [city && city !== name ? city : "", st, country].filter(Boolean).join(", "),
          city: city || name,
          state: st,
          country,
          postcode,
          type: item.type || "place",
          isPlace: true,
        };
      });
  } catch (nomErr) {
    console.warn("Nominatim fallback failed:", nomErr.message);
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchLocationsInternal(query = "", { city = "", state = "" } = {}) {
  const q = String(query || "").trim();
  const rawCity = String(city || "").trim();
  const normCity = normalizeCityName(rawCity);
  const normState = String(state || "").trim();

  // Default top cities when no query and no city filter
  if (!q && !normCity) {
    return DEFAULT_TOP_LOCATIONS;
  }
  if (q.length < 2 && !normCity) {
    return getPrefixCities(q);
  }

  const cacheKey = `${q.toLowerCase()}|${normCity.toLowerCase()}|${normState.toLowerCase()}`;
  const cached = locationCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  // Deduplicate concurrent identical upstream requests
  if (inflightRequests.has(cacheKey)) {
    return inflightRequests.get(cacheKey);
  }

  const promise = (async () => {
    let results = [];
    const parseOpts = { targetQuery: q, targetCity: normCity, targetState: normState };

    // 1. Primary: Run Photon (osm_tag=place) + Indian Postal Office prefix search IN PARALLEL for area queries
    if (normCity && q) {
      const [scopedFeatures, postalResults] = await Promise.all([
        queryPhoton(`${q} ${normCity}`, { limit: 20 }),
        queryPostalOffices(q, { targetCity: normCity, targetState: normState }),
      ]);
      const photonResults = parsePhotonFeatures(scopedFeatures, parseOpts);

      const seen = new Set();
      const merged = [];
      for (const item of [...postalResults, ...photonResults]) {
        const k = `${item.name.toLowerCase()}|${item.state.toLowerCase()}`;
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(item);
        }
      }

      // Retry wider (state-scoped) only if still sparse
      if (merged.length < 3) {
        const widerFeatures = await queryPhoton(normState ? `${q} ${normState}` : q, { limit: 20 });
        const widerParsed = parsePhotonFeatures(widerFeatures, parseOpts);
        for (const item of widerParsed) {
          const k = `${item.name.toLowerCase()}|${item.state.toLowerCase()}`;
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(item);
          }
        }
      }

      const qLower = q.toLowerCase();
      merged.sort((a, b) => {
        const sa = scoreNameMatch(a.name, qLower);
        const sb = scoreNameMatch(b.name, qLower);
        if (sb !== sa) return sb - sa;
        if (Boolean(b.postcode) !== Boolean(a.postcode)) return b.postcode ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
      results = merged.slice(0, 20);
    } else if (normCity && !q) {
      const cityFeatures = await queryPhoton(normState ? `${normCity} ${normState}` : normCity, { limit: 25 });
      results = parsePhotonFeatures(cityFeatures, parseOpts);
    } else {
      const features = await queryPhoton(q, { limit: 25 });
      results = parsePhotonFeatures(features, parseOpts);
    }

    // 2. Fallback: Nominatim
    if (results.length === 0) {
      const nomQuery = [q, normCity, normState].filter(Boolean).join(", ");
      results = await queryNominatim(nomQuery, { state: normState });
    }

    // 3. Fallback: A–Z Indian prefix cities, then curated default hubs (only for general city search)
    if (results.length === 0 && !normCity && q) {
      results = getPrefixCities(q);
      if (results.length === 0) {
        const qLower = q.toLowerCase();
        results = DEFAULT_TOP_LOCATIONS.filter(
          (item) =>
            item.label.toLowerCase().startsWith(qLower) ||
            item.mainText.toLowerCase().startsWith(qLower)
        );
      }
    }

    // Prioritize prefix matches first across all general city results
    if (!normCity && q && results.length > 1) {
      const qLower = q.toLowerCase();
      results.sort((a, b) => {
        const aName = String(a.name || a.mainText || a.label || "").toLowerCase();
        const bName = String(b.name || b.mainText || b.label || "").toLowerCase();
        const aStarts = aName.startsWith(qLower) ? 1 : 0;
        const bStarts = bName.startsWith(qLower) ? 1 : 0;
        if (bStarts !== aStarts) return bStarts - aStarts;
        return 0;
      });
    }

    locationCache.set(cacheKey, { timestamp: Date.now(), data: results });
    if (locationCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = locationCache.keys().next().value;
      locationCache.delete(oldestKey);
    }

    return results;
  })();

  inflightRequests.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inflightRequests.delete(cacheKey);
  }
}

const reverseCache = new Map();

async function reverseGeocodeInternal(lat, lon) {
  const numLat = Number(lat);
  const numLon = Number(lon);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLon) || Math.abs(numLat) > 90 || Math.abs(numLon) > 180) {
    return null;
  }

  // Round to ~100m grid for fast cache reuse
  const cacheKey = `${numLat.toFixed(3)},${numLon.toFixed(3)}`;
  const cached = reverseCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  let result = null;

  // 1. Primary: Nominatim reverse (with required server-side User-Agent)
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(numLat)}&lon=${encodeURIComponent(numLon)}&accept-language=en&addressdetails=1`;
    const resp = await fetch(nomUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "CareerFast-JobPortal/1.0 (contact@careerfast.in)",
        Accept: "application/json",
      },
    });
    clearTimeout(timeout);
    if (resp.ok) {
      const data = await resp.json();
      const addr = data?.address || {};
      const city = addr.city || addr.town || addr.village || addr.state_district || addr.county || "";
      const area = addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || addr.road || "";
      const state = addr.state || "";
      const pincode = addr.postcode || "";
      if (city || state) {
        result = { city, state, area, pincode, country: addr.country || "India" };
      }
    }
  } catch (err) {
    console.warn("Nominatim reverse geocode failed:", err.message);
  }

  // 2. Fallback: Photon reverse
  if (!result) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const photonUrl = `https://photon.komoot.io/reverse?lat=${encodeURIComponent(numLat)}&lon=${encodeURIComponent(numLon)}&lang=en`;
      const resp = await fetch(photonUrl, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = await resp.json();
        const p = data?.features?.[0]?.properties || {};
        const city = p.city || p.county || p.district || "";
        const area = p.district && p.district !== city ? p.district : (p.name && p.name !== city ? p.name : "");
        const state = p.state || "";
        const pincode = p.postcode || "";
        if (city || state) {
          result = { city, state, area, pincode, country: p.country || "India" };
        }
      }
    } catch (err) {
      console.warn("Photon reverse geocode failed:", err.message);
    }
  }

  if (result) {
    reverseCache.set(cacheKey, { timestamp: Date.now(), data: result });
    if (reverseCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = reverseCache.keys().next().value;
      reverseCache.delete(oldestKey);
    }
  }

  return result;
}

const LocationController = {
  DEFAULT_TOP_LOCATIONS,
  fetchLocationsInternal,
  reverseGeocodeInternal,
  searchLocations: async (req, res) => {
    try {
      const q = (req.query.q || req.query.query || req.query.keyword || "").trim();
      const city = (req.query.city || "").trim();
      const state = (req.query.state || "").trim();
      const results = await fetchLocationsInternal(q, { city, state });
      return res.status(200).json({
        success: true,
        data: results,
      });
    } catch (error) {
      console.error("Error in searchLocations:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to search locations",
        data: DEFAULT_TOP_LOCATIONS,
      });
    }
  },
  reverseGeocode: async (req, res) => {
    try {
      const { lat, lon } = req.query;
      const result = await reverseGeocodeInternal(lat, lon);
      if (!result) {
        return res.status(404).json({
          success: false,
          message: "Could not resolve address for the provided coordinates.",
        });
      }
      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      console.error("Error in reverseGeocode:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to reverse geocode location",
      });
    }
  },
};

module.exports = LocationController;
