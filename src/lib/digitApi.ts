const PGR_BASE = '/pgr';
export const DIGIT_AUTH_TOKEN_URL = '/user/oauth/token';

let accessToken: string | null = null;
let userUuid: string | null = null;
let loginInFlight: Promise<string> | null = null;
let serviceCodes: Array<{ code: string; name: string }> | null = null;

type RequestInfo = {
  apiId: string;
  authToken: string;
  userInfo?: {
    uuid: string;
    tenantId: string;
    type: string;
    roles: Array<{ code: string; tenantId: string }>;
  };
};

const defaultRequestInfo = (action: string, authToken = '', tenantId = 'pg.citya'): RequestInfo => ({
  apiId: 'Rainmaker',
  authToken,
  ...(userUuid && {
    userInfo: {
      uuid: userUuid,
      tenantId,
      type: 'EMPLOYEE',
      roles: [
        { code: 'EMPLOYEE', tenantId },
        { code: 'CITIZEN', tenantId },
        { code: 'GRO', tenantId },
        { code: 'DGRO', tenantId },
        { code: 'PGR_LME', tenantId },
        { code: 'CSR', tenantId },
        { code: 'SUPERUSER', tenantId },
      ],
    },
  }),
});

async function postJson<TResponse>(url: string, body: unknown): Promise<TResponse> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // leave as text
  }

  if (!res.ok) {
    throw new Error(`DIGIT request failed (${res.status}): ${typeof json === 'string' ? json : text}`);
  }

  return (json as TResponse) ?? ({} as TResponse);
}

/**
 * Normalize Kenya phone number to DIGIT format (10 digits)
 * Accepts: 0712345678 (10), +254712345678 (13), 712345678 (9)
 * Returns: 0712345678 (10 digits with leading 0)
 */
function normalizePhoneNumber(phone?: string): string {
  if (!phone) return '0700000000'; // Safe fallback with valid format
  
  // Remove all non-digits
  let cleaned = phone.replace(/\D/g, '');
  
  // If it starts with 254 (country code), remove it
  if (cleaned.startsWith('254')) {
    cleaned = cleaned.substring(3);
  }
  
  // If it doesn't start with 0, prepend it
  if (!cleaned.startsWith('0')) {
    cleaned = '0' + cleaned;
  }
  
  // Ensure it's exactly 10 digits (Kenya format with leading 0)
  if (cleaned.length !== 10) {
    console.warn(`Phone number "${phone}" normalized to "${cleaned}" but expected 10 digits`);
  }
  
  return cleaned;
}

async function loginAttempt(params: {
  username: string;
  password: string;
  tenantId: string;
  userType: 'EMPLOYEE';
}) {
  const form = new URLSearchParams({
    username: params.username,
    password: params.password,
    grant_type: 'password',
    scope: 'read',
    tenantId: params.tenantId,
    userType: params.userType,
  });

  const res = await fetch(DIGIT_AUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ZWdvdi11c2VyLWNsaWVudDo=',
    },
    body: form.toString(),
  });

  const json = (await res.json()) as { access_token?: string; UserRequest?: { uuid?: string } };
  if (!res.ok || !json.access_token) {
    throw new Error(`DIGIT login failed (${res.status}): ${JSON.stringify(json)}`);
  }

  // Extract and store user UUID
  if (json.UserRequest?.uuid) {
    userUuid = json.UserRequest.uuid;
  }

  return json.access_token;
}

export async function login(tenantId = 'pg.citya') {
  if (accessToken) return accessToken;
  if (loginInFlight) return loginInFlight;

  loginInFlight = (async () => {
    try {
      const token = await loginAttempt({
        username: 'DEV',
        password: 'eGov@123',
        tenantId,
        userType: 'EMPLOYEE',
      });
      accessToken = token;
      console.log('login access_token acquired (EMPLOYEE)');
      return token;
    } finally {
      loginInFlight = null;
    }
  })();

  return loginInFlight;
}

/**
 * Fetch all valid service codes from DIGIT MDMS
 * Caches result for reuse
 */
export async function getValidServiceCodes(tenantId = 'pg.citya'): Promise<Array<{ code: string; name: string }>> {
  // Return cached if available
  if (serviceCodes) {
    return serviceCodes;
  }

  if (!accessToken) {
    await login(tenantId);
  }

  const url = `/mdms/mdms-v2/v2/_search`;

  const body = {
    RequestInfo: defaultRequestInfo('_search', accessToken ?? '', tenantId),
    MdmsCriteria: {
      tenantId,
      schemaCode: 'RAINMAKER-PGR.ServiceDefs',
      limit: 100,
    },
  };

  try {
    const response = await postJson<any>(url, body);
    console.log('📋 Available service codes from MDMS:', response);

    // Extract service codes from response
    // Structure may vary, but typically ServiceDefs or similar
    if (response.ServiceDefs) {
      serviceCodes = response.ServiceDefs.map((svc: any) => ({
        code: svc.code || svc.serviceCode,
        name: svc.name,
      }));
    } else if (response['RAINMAKER-PGR.ServiceDefs']) {
      serviceCodes = response['RAINMAKER-PGR.ServiceDefs'].map((svc: any) => ({
        code: svc.code || svc.serviceCode,
        name: svc.name,
      }));
    }

    console.log(`✅ Found ${serviceCodes?.length || 0} valid service codes`);
    return serviceCodes || [];
  } catch (error) {
    console.error('❌ Failed to fetch service codes:', error);
    // Return fallback codes if MDMS fails
    return [
      { code: 'DamagedRoad', name: 'Damaged Road' },
      { code: 'GarbageNeedsTobeCleared', name: 'Garbage Needs to be Cleared' },
      { code: 'StreetLightNotWorking', name: 'Street Light Not Working' },
    ];
  }
}

export async function searchComplaints(tenantId = 'pg.citya', limit = 10) {
  if (!accessToken) {
    await login(tenantId);
  }

  const url = `/pgr/pgr-services/v2/request/_search?tenantId=${encodeURIComponent(tenantId)}&limit=${encodeURIComponent(
    String(limit)
  )}`;

  const body = {
    RequestInfo: defaultRequestInfo('_search', accessToken ?? '', tenantId),
  };

  const response = await postJson<any>(url, body);
  console.log('searchComplaints response:', response);
  return response;
}

export async function createComplaint(complaintData: any, tenantId = 'pg.citya') {
  if (!accessToken) {
    await login(tenantId);
  }

  const url = `/pgr/pgr-services/v2/request/_create`;

  const body = {
    RequestInfo: defaultRequestInfo('_create', accessToken ?? '', tenantId),
    service: complaintData,
  };

  const response = await postJson<any>(url, body);
  console.log('createComplaint response:', response);
  return response;
}

/**
 * Create a story/complaint via real DIGIT API
 * Maps Story submission to DIGIT service object format
 */
export async function createStoryViaDigit(submission: any, tenantId = 'pg.citya') {
  if (!accessToken) {
    await login(tenantId);
  }

  // Map issue category to DIGIT PGR service code (must match MDMS ServiceDefs)
  // Valid confirmed codes from DIGIT backend: StreetLightNotWorking, DamagedRoad, GarbageNeedsTobeCleared
  const serviceCodeMap: Record<string, string> = {
    roads: 'DamagedRoad',
    water: 'DamagedRoad', // Fallback - water issues use general DamagedRoad
    waste: 'GarbageNeedsTobeCleared',
    streetlights: 'StreetLightNotWorking',
    noise: 'DamagedRoad', // Fallback
    other: 'DamagedRoad', // Fallback
  };

  const serviceCode = submission.issueCategory 
    ? serviceCodeMap[submission.issueCategory] || 'GENERAL'
    : 'GENERAL';

  // Build DIGIT service object - match Postman format exactly
  const digitService = {
    tenantId,
    serviceCode,
    description: submission.description || submission.title,
    address: {
      geoLocation: {
        latitude: submission.lat || -1.29,
        longitude: submission.lng || 36.82,
      },
      city: 'Nairobi',
      locality: submission.wardCode ? { code: submission.wardCode } : { code: 'nairobi_central' },
    },
    source: 'web',
    citizen: {
      name: submission.reporterName || 'Citizen',
      mobileNumber: normalizePhoneNumber(submission.reporterPhone),
    },
  };

  // Create via API
  const url = `/pgr/pgr-services/v2/request/_create`;

  const body = {
    RequestInfo: defaultRequestInfo('_create', accessToken ?? '', tenantId),
    service: digitService,
    workflow: { action: 'APPLY' },
  };

  console.log('📤 Sending createStory request:', JSON.stringify(body, null, 2));

  try {
    const response = await postJson<any>(url, body);
    console.log('✅ createStoryViaDigit response:', response);

    // Extract the created service from response
    if (response.ServiceWrappers?.length > 0) {
      const serviceWrapper = response.ServiceWrappers[0];
      const digitResponseService = serviceWrapper.service;

      console.log('✅ Service created with ID:', digitResponseService.id, 'Request ID:', digitResponseService.serviceRequestId);

      // Map response back to Story format
      const story = {
        id: digitResponseService.id,
        ticketId: digitResponseService.serviceRequestId,
        tenantId: digitResponseService.tenantId,
        category: submission.category || 'complaint',
        issueCategory: submission.issueCategory,
        serviceCode,
        title: submission.title,
        description: submission.description || submission.title,
        lat: submission.lat || -1.29,
        lng: submission.lng || 36.82,
        wardCode: submission.wardCode,
        wardName: submission.wardName,
        createdAt: digitResponseService.createdDate ? new Date(digitResponseService.createdDate).toISOString() : new Date().toISOString(),
        updatedAt: digitResponseService.lastModifiedDate ? new Date(digitResponseService.lastModifiedDate).toISOString() : new Date().toISOString(),
        source: 'NAIROBI_ENGAGEMENT' as const,
        reporterName: submission.reporterName,
        reporterPhone: submission.reporterPhone,
        citizen: {
          name: submission.reporterName || 'Citizen',
          mobileNumber: submission.reporterPhone,
        },
        status: 'new',
        priority: 'MEDIUM',
        serviceRating: submission.serviceRating,
        slaDeadline: digitResponseService.slaDeadline || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        sla: {
          dueInHours: 168,
          remaining: 168,
          deadline: digitResponseService.slaDeadline || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        },
        history: [
          {
            id: 'h1',
            performedBy: submission.reporterName || 'Citizen',
            performedByRole: 'citizen' as const,
            action: 'CREATE' as const,
            timestamp: new Date().toISOString(),
            note: 'Report submitted',
          },
        ],
        updates: [
          {
            id: 'u1',
            message: 'Your report has been received.',
            author: 'System',
            authorType: 'staff' as const,
            createdAt: new Date().toISOString(),
          },
        ],
      };

      return story;
    }

    throw new Error('No service created in response');
  } catch (error) {
    console.error('❌ createStoryViaDigit error:', error);
    throw error;
  }
}

