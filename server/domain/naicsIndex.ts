/**
 * The NAICS 2022 branch index broad discovery starts from (§122, §124).
 *
 * An index across the economy, never a restriction on which arrangements can
 * exist: discovery walks these branches so every part of the economy is
 * screened, and an arrangement whose buyer sits in no listed branch is still
 * whatever its evidence says it is. The sectors are `NAICS_SECTORS`; the
 * branches are the classification's own 3-digit subsectors, plus the 4-digit
 * industry groups of the subsectors so broad that one code would hide most of
 * the buyers inside it (professional services, administrative support,
 * ambulatory health care, real estate, specialty trades, repair, personal
 * services, restaurants). Titles are the classification's, verbatim — public
 * data, so a small static table rather than a download; the datasets' own
 * printed titles (`knowledge_industries`) win where both exist.
 */
import { NAICS_SECTORS, sectorOf } from './commercialKnowledge.ts';

export const NAICS_BRANCHES: Record<string, string> = {
  '111': 'Crop Production',
  '112': 'Animal Production and Aquaculture',
  '113': 'Forestry and Logging',
  '114': 'Fishing, Hunting and Trapping',
  '115': 'Support Activities for Agriculture and Forestry',
  '211': 'Oil and Gas Extraction',
  '212': 'Mining (except Oil and Gas)',
  '213': 'Support Activities for Mining',
  '221': 'Utilities',
  '236': 'Construction of Buildings',
  '237': 'Heavy and Civil Engineering Construction',
  '238': 'Specialty Trade Contractors',
  '2381': 'Foundation, Structure, and Building Exterior Contractors',
  '2382': 'Building Equipment Contractors',
  '2383': 'Building Finishing Contractors',
  '2389': 'Other Specialty Trade Contractors',
  '311': 'Food Manufacturing',
  '312': 'Beverage and Tobacco Product Manufacturing',
  '313': 'Textile Mills',
  '314': 'Textile Product Mills',
  '315': 'Apparel Manufacturing',
  '316': 'Leather and Allied Product Manufacturing',
  '321': 'Wood Product Manufacturing',
  '322': 'Paper Manufacturing',
  '323': 'Printing and Related Support Activities',
  '324': 'Petroleum and Coal Products Manufacturing',
  '325': 'Chemical Manufacturing',
  '326': 'Plastics and Rubber Products Manufacturing',
  '327': 'Nonmetallic Mineral Product Manufacturing',
  '331': 'Primary Metal Manufacturing',
  '332': 'Fabricated Metal Product Manufacturing',
  '333': 'Machinery Manufacturing',
  '334': 'Computer and Electronic Product Manufacturing',
  '335': 'Electrical Equipment, Appliance, and Component Manufacturing',
  '336': 'Transportation Equipment Manufacturing',
  '337': 'Furniture and Related Product Manufacturing',
  '339': 'Miscellaneous Manufacturing',
  '423': 'Merchant Wholesalers, Durable Goods',
  '424': 'Merchant Wholesalers, Nondurable Goods',
  '425': 'Wholesale Trade Agents and Brokers',
  '441': 'Motor Vehicle and Parts Dealers',
  '444': 'Building Material and Garden Equipment and Supplies Dealers',
  '445': 'Food and Beverage Retailers',
  '449': 'Furniture, Home Furnishings, Electronics, and Appliance Retailers',
  '455': 'General Merchandise Retailers',
  '456': 'Health and Personal Care Retailers',
  '457': 'Gasoline Stations and Fuel Dealers',
  '458': 'Clothing, Clothing Accessories, Shoe, and Jewelry Retailers',
  '459': 'Sporting Goods, Hobby, Musical Instrument, Book, and Miscellaneous Retailers',
  '481': 'Air Transportation',
  '482': 'Rail Transportation',
  '483': 'Water Transportation',
  '484': 'Truck Transportation',
  '485': 'Transit and Ground Passenger Transportation',
  '486': 'Pipeline Transportation',
  '487': 'Scenic and Sightseeing Transportation',
  '488': 'Support Activities for Transportation',
  '491': 'Postal Service',
  '492': 'Couriers and Messengers',
  '493': 'Warehousing and Storage',
  '512': 'Motion Picture and Sound Recording Industries',
  '513': 'Publishing Industries',
  '516': 'Broadcasting and Content Providers',
  '517': 'Telecommunications',
  '518': 'Computing Infrastructure Providers, Data Processing, Web Hosting, and Related Services',
  '519': 'Web Search Portals, Libraries, Archives, and Other Information Services',
  '522': 'Credit Intermediation and Related Activities',
  '523': 'Securities, Commodity Contracts, and Other Financial Investments and Related Activities',
  '524': 'Insurance Carriers and Related Activities',
  '525': 'Funds, Trusts, and Other Financial Vehicles',
  '531': 'Real Estate',
  '5311': 'Lessors of Real Estate',
  '5312': 'Offices of Real Estate Agents and Brokers',
  '5313': 'Activities Related to Real Estate',
  '532': 'Rental and Leasing Services',
  '533': 'Lessors of Nonfinancial Intangible Assets (except Copyrighted Works)',
  '541': 'Professional, Scientific, and Technical Services',
  '5411': 'Legal Services',
  '5412': 'Accounting, Tax Preparation, Bookkeeping, and Payroll Services',
  '5413': 'Architectural, Engineering, and Related Services',
  '5414': 'Specialized Design Services',
  '5415': 'Computer Systems Design and Related Services',
  '5416': 'Management, Scientific, and Technical Consulting Services',
  '5417': 'Scientific Research and Development Services',
  '5418': 'Advertising, Public Relations, and Related Services',
  '5419': 'Other Professional, Scientific, and Technical Services',
  '551': 'Management of Companies and Enterprises',
  '561': 'Administrative and Support Services',
  '5611': 'Office Administrative Services',
  '5612': 'Facilities Support Services',
  '5613': 'Employment Services',
  '5614': 'Business Support Services',
  '5615': 'Travel Arrangement and Reservation Services',
  '5616': 'Investigation and Security Services',
  '5617': 'Services to Buildings and Dwellings',
  '5619': 'Other Support Services',
  '562': 'Waste Management and Remediation Services',
  '611': 'Educational Services',
  '621': 'Ambulatory Health Care Services',
  '6211': 'Offices of Physicians',
  '6212': 'Offices of Dentists',
  '6213': 'Offices of Other Health Practitioners',
  '6214': 'Outpatient Care Centers',
  '6215': 'Medical and Diagnostic Laboratories',
  '6216': 'Home Health Care Services',
  '6219': 'Other Ambulatory Health Care Services',
  '622': 'Hospitals',
  '623': 'Nursing and Residential Care Facilities',
  '624': 'Social Assistance',
  '711': 'Performing Arts, Spectator Sports, and Related Industries',
  '712': 'Museums, Historical Sites, and Similar Institutions',
  '713': 'Amusement, Gambling, and Recreation Industries',
  '721': 'Accommodation',
  '722': 'Food Services and Drinking Places',
  '7223': 'Special Food Services',
  '7224': 'Drinking Places (Alcoholic Beverages)',
  '7225': 'Restaurants and Other Eating Places',
  '811': 'Repair and Maintenance',
  '8111': 'Automotive Repair and Maintenance',
  '8112': 'Electronic and Precision Equipment Repair and Maintenance',
  '8113': 'Commercial and Industrial Machinery and Equipment (except Automotive and Electronic) Repair and Maintenance',
  '8114': 'Personal and Household Goods Repair and Maintenance',
  '812': 'Personal and Laundry Services',
  '8121': 'Personal Care Services',
  '8122': 'Death Care Services',
  '8123': 'Drycleaning and Laundry Services',
  '8129': 'Other Personal Services',
  '813': 'Religious, Grantmaking, Civic, Professional, and Similar Organizations',
  '814': 'Private Households',
  '921': 'Executive, Legislative, and Other General Government Support',
  '922': 'Justice, Public Order, and Safety Activities',
  '923': 'Administration of Human Resource Programs',
  '924': 'Administration of Environmental Quality Programs',
  '925': 'Administration of Housing Programs, Urban Planning, and Community Development',
  '926': 'Administration of Economic Programs',
  '927': 'Space Research and Technology',
  '928': 'National Security and International Affairs',
};

export interface NaicsBranch {
  code: string;
  title: string;
  sector: string;
  sectorName: string;
}

/** Every branch of the index, in code order. A branch with listed 4-digit groups is still a branch of its own. Pure. */
export function naicsBranches(): NaicsBranch[] {
  return Object.entries(NAICS_BRANCHES)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([code, title]) => {
      const sector = sectorOf(code);
      return { code, title, sector, sectorName: NAICS_SECTORS[sector]?.name ?? sector };
    });
}

/** The narrowest branch of the index a code falls in (its 4-digit group where listed, else its subsector), or null. Pure. */
export function branchOf(code: string): string | null {
  for (let n = Math.min(4, code.length); n >= 3; n--) {
    const prefix = code.slice(0, n);
    if (NAICS_BRANCHES[prefix]) return prefix;
  }
  return null;
}

/**
 * The QCEW industry code BLS publishes a NAICS code under: the split sectors
 * are written as ranges (31-33, 44-45, 48-49); everything else is its digits.
 */
export function qcewIndustryCode(code: string): string {
  if (code === '31') return '31-33';
  if (code === '44') return '44-45';
  if (code === '48') return '48-49';
  return code;
}

/**
 * The newest QCEW annual average BLS has published: a year's annual figures
 * appear in early September of the next year, so from October onward the
 * previous year is out, and before it the year before that. Pure.
 */
export function qcewAnnualYear(now: Date): number {
  return now.getUTCMonth() >= 9 ? now.getUTCFullYear() - 1 : now.getUTCFullYear() - 2;
}
