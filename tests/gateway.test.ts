import { describe, expect, it, vi } from 'vitest';
import { createGatewayRegistry } from '../src/gateway/gatewayRegistry.js';
import { DefaultLubeLoggerGateway } from '../src/gateway/lubeLoggerGateway.js';

describe('LubeLoggerGateway', () => {
  const mockVehicles = [
    {
      id: 1,
      year: 2020,
      make: 'Subaru',
      model: 'Outback',
      licensePlate: 'SUB-123',
      fuelType: 'Gasoline',
      tags: ['daily'],
    },
    {
      id: 2,
      year: 2021,
      make: 'Ford',
      model: 'F-150',
      licensePlate: 'TRK-999',
      fuelType: 'Gasoline',
    },
  ];

  it('sends x-api-key and culture-invariant headers', async () => {
    let capturedHeaders: Record<string, string> | undefined;

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify(mockVehicles), { status: 200 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'my-secret-key',
      fetchFn: mockFetch as any,
    });

    const vehicles = await gateway.listVehicles();
    expect(vehicles).toHaveLength(2);
    expect(capturedHeaders?.['x-api-key']).toBe('my-secret-key');
    expect(capturedHeaders?.['culture-invariant']).toBe('true');
  });

  it('sends Basic Auth header when username and password are provided', async () => {
    let capturedHeaders: Record<string, string> | undefined;

    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify(mockVehicles), { status: 200 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      username: 'user1',
      password: 'secretpassword',
      fetchFn: mockFetch as any,
    });

    await gateway.listVehicles();
    const expectedAuth = `Basic ${Buffer.from('user1:secretpassword').toString('base64')}`;
    expect(capturedHeaders?.['Authorization']).toBe(expectedAuth);
  });

  it('caches vehicles and refreshes when forceSync is true', async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      return new Response(JSON.stringify(mockVehicles), { status: 200 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'key',
      cacheTtlSeconds: 60,
      fetchFn: mockFetch as any,
    });

    await gateway.listVehicles();
    expect(callCount).toBe(1);

    // Second call without forceSync uses cache
    await gateway.listVehicles();
    expect(callCount).toBe(1);

    // Call with forceSync triggers fetch
    await gateway.listVehicles({ forceSync: true });
    expect(callCount).toBe(2);
  });

  it('fetches vehicle info and calculates maintenance summary', async () => {
    const mockInfo = {
      vehicleData: mockVehicles[0],
      lastReportedOdometer: 45000,
      serviceRecordCount: 3,
      serviceRecordCost: 150.50,
      repairRecordCount: 1,
      repairRecordCost: 200.00,
      upgradeRecordCount: 0,
      upgradeRecordCost: 0,
      gasRecordCount: 10,
      gasRecordCost: 450.00,
      taxRecordCount: 1,
      taxRecordCost: 75.00,
      veryUrgentReminderCount: 1,
      urgentReminderCount: 0,
      notUrgentReminderCount: 2,
      pastDueReminderCount: 0,
    };

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = url.toString();
      if (urlStr.includes('/api/vehicles')) {
        return new Response(JSON.stringify(mockVehicles), { status: 200 });
      }
      if (urlStr.includes('/api/vehicle/info')) {
        return new Response(JSON.stringify(mockInfo), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'key',
      fetchFn: mockFetch as any,
    });

    const summary = await gateway.getMaintenanceSummary(1);
    expect(summary.vehicleId).toBe(1);
    expect(summary.totalCost).toBe(150.50 + 200.00 + 450.00 + 75.00);
    expect(summary.serviceCost).toBe(150.50);
    expect(summary.urgentRemindersCount).toBe(1);
  });

  it('queries records with filters and resolves vehicle name', async () => {
    let requestedUrl = '';
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      requestedUrl = url.toString();
      if (requestedUrl.includes('/api/vehicles')) {
        return new Response(JSON.stringify(mockVehicles), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: 101, description: 'Oil Change', cost: 55 }]), { status: 200 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'key',
      fetchFn: mockFetch as any,
    });

    const records = await gateway.getRecords('service', {
      vehicle: 'Subaru Outback',
      startDate: '2026-01-01',
      limit: 10,
    });

    expect(records).toHaveLength(1);
    expect(requestedUrl).toContain('vehicleId=1');
    expect(requestedUrl).toContain('startDate=2026-01-01');
  });

  it('handles record mutation facades (create, update, delete)', async () => {
    let lastMethod = '';
    let lastUrl = '';
    let lastBody = '';

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      lastMethod = init?.method ?? 'GET';
      lastUrl = url.toString();
      lastBody = init?.body ? String(init.body) : '';

      if (lastUrl.includes('/api/vehicles')) {
        return new Response(JSON.stringify(mockVehicles), { status: 200 });
      }
      if (lastUrl.includes('/all')) {
        return new Response(JSON.stringify([{ id: 55, vehicleId: 1 }]), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, message: 'Success' }), { status: 200 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'key',
      fetchFn: mockFetch as any,
    });

    // Create record
    const createRes = await gateway.manageRecords({
      recordType: 'service',
      action: 'create',
      vehicle: 1,
      description: 'Brake pads replacement',
      cost: 180,
      odometer: 48000,
    });
    expect(createRes.success).toBe(true);
    expect(lastMethod).toBe('POST');
    expect(lastUrl).toContain('/api/vehicle/servicerecords/add');
    expect(lastBody).toContain('Brake pads replacement');

    // Update record
    const updateRes = await gateway.manageRecords({
      recordType: 'service',
      action: 'update',
      id: 55,
      description: 'Updated brake pads replacement',
      cost: 200,
    });
    expect(updateRes.success).toBe(true);
    expect(lastMethod).toBe('PUT');
    expect(lastUrl).toContain('/api/vehicle/servicerecords/update');

    // Delete record
    const deleteRes = await gateway.manageRecords({
      recordType: 'service',
      action: 'delete',
      id: 55,
    });
    expect(deleteRes.success).toBe(true);
    expect(lastMethod).toBe('DELETE');
    expect(lastUrl).toContain('/api/vehicle/servicerecords/delete?id=55');
  });

  describe('updates keep the fields the caller did not provide', () => {
    const files = [{ name: 'invoice.pdf', location: '/documents/invoice.pdf', isPending: false }];
    const extraFields = [{ name: 'Garage', value: 'ACME', isRequired: false, fieldType: 0 }];
    const base = { id: 55, vehicleId: 1, notes: 'keep me', tags: 'a b', files, extraFields };

    function setup(stored: Record<string, unknown>, vehicles: unknown[] = mockVehicles) {
      const puts: Array<{ url: string; body: any }> = [];
      const gateway = new DefaultLubeLoggerGateway({
        serverUrl: 'http://test-lubelogger:8383',
        apiKey: 'key',
        fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
          const { pathname } = new URL(url.toString());
          if (init?.method === 'PUT') {
            puts.push({ url: pathname, body: JSON.parse(String(init.body)) });
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
          return new Response(JSON.stringify(pathname === '/api/vehicles' ? vehicles : [stored]), {
            status: 200,
          });
        }) as any,
      });
      return { gateway, puts };
    }

    it.each(['service', 'repair', 'upgrade', 'tax', 'gas'] as const)('%s record', async (recordType) => {
      const stored = { ...base, date: '2024-03-02', odometer: 41234, description: 'Original', cost: 123.45, fuelConsumed: 35.7, isFillToFull: false };
      const { gateway, puts } = setup(stored);
      await gateway.manageRecords({ recordType, action: 'update', id: 55, cost: 150 });
      expect(puts).toHaveLength(1);
      expect(puts[0]!.url).toBe(`/api/vehicle/${recordType}records/update`);
      expect(puts[0]!.body).toEqual({ ...stored, id: '55', cost: '150' });
    });

    it('odometer record, including its initial reading and equipment', async () => {
      const stored = { ...base, date: '2024-03-02', initialOdometer: 41000, odometer: 41234, equipmentRecordId: '3' };
      const { gateway, puts } = setup(stored);
      await gateway.manageRecords({ recordType: 'odometer', action: 'update', recordId: 55, odometer: 41300 });
      expect(puts[0]!.body).toEqual({ ...stored, odometer: '41300' });
    });

    it('note, whose text can be given as notes', async () => {
      const stored = { id: 55, vehicleId: 1, description: 'Original', noteText: 'body', pinned: true, tags: 'a b', files, extraFields };
      const { gateway, puts } = setup(stored);
      await gateway.manageRecords({ recordType: 'note', action: 'update', id: 55, description: 'New' });
      await gateway.manageRecords({ recordType: 'note', action: 'update', id: 55, notes: 'New body' });
      expect(puts[0]!.body).toEqual({ ...stored, id: '55', description: 'New' });
      expect(puts[1]!.body).toEqual({ ...stored, id: '55', noteText: 'New body' });
    });

    it('reminder, using the configured metric instead of the computed one', async () => {
      const stored = { id: 55, vehicleId: 1, description: 'Original', metric: 'Odometer', userMetric: 'Both', dueDate: '2030-01-02', dueOdometer: 50000, notes: 'keep me', tags: 'a b' };
      const { gateway, puts } = setup(stored);
      await gateway.manageReminders({ action: 'update', id: 55, description: 'New' });
      await gateway.manageReminders({ action: 'update', id: 55, metric: 'Date' });
      expect(puts[0]!.body).toEqual({ ...stored, id: '55', description: 'New', metric: 'Both' });
      expect(puts[1]!.body).toEqual({ ...stored, id: '55', metric: 'Date' });
    });

    it('reminder switched to a metric it did not use needs the matching due value', async () => {
      const byOdometer = setup({ id: 55, metric: 'Odometer', userMetric: 'Odometer', dueDate: '0001-01-01', dueOdometer: 50000 });
      await expect(
        byOdometer.gateway.manageReminders({ action: 'update', id: 55, metric: 'Both' }),
      ).rejects.toThrow('dueDate is required');
      const byDate = setup({ id: 55, metric: 'Date', userMetric: 'Date', dueDate: '2030-01-02', dueOdometer: 0 });
      await expect(
        byDate.gateway.manageReminders({ action: 'update', id: 55, metric: 'Odometer' }),
      ).rejects.toThrow('dueOdometer is required');
      expect([...byOdometer.puts, ...byDate.puts]).toHaveLength(0);

      await byDate.gateway.manageReminders({ action: 'update', id: 55, metric: 'Both', dueOdometer: 60000 });
      expect(byDate.puts[0]!.body).toMatchObject({ metric: 'Both', dueDate: '2030-01-02', dueOdometer: '60000' });
    });

    it('fuel record of a combustion vehicle leaves out the state of charge, always read back as 0', async () => {
      const { gateway, puts } = setup({ ...base, startingSoc: 0, endingSoc: 0 });
      await gateway.manageRecords({ recordType: 'gas', action: 'update', id: 55, cost: 150 });
      expect(puts[0]!.body).not.toHaveProperty('startingSoc');
      expect(puts[0]!.body).not.toHaveProperty('endingSoc');
    });

    it('plan and supply', async () => {
      const plan = { ...base, description: 'Original', cost: 123.45, type: 'RepairRecord', priority: 'Critical', progress: 'Testing' };
      const planSetup = setup(plan);
      await planSetup.gateway.managePlans({ action: 'update', id: 55, cost: 150 });
      expect(planSetup.puts[0]!.body).toEqual({ ...plan, id: '55', cost: '150' });

      const supply = { ...base, date: '2024-03-02', description: 'Original', cost: 123.45, partNumber: 'PN1', partSupplier: 'Shop', partQuantity: 4 };
      const supplySetup = setup(supply);
      await supplySetup.gateway.manageSupplies({ action: 'update', id: 55, partQuantity: 3 });
      expect(supplySetup.puts[0]!.body).toEqual({ ...supply, id: '55', partQuantity: '3' });
    });

    it('vehicle', async () => {
      const { gateway, puts } = setup({}, [
        { ...mockVehicles[0], useHours: true, odometerOptional: true, vehicleIdentifier: 'Garage', extraFields },
      ]);
      await gateway.manageVehicles({ action: 'update', vehicle: 'Outback', year: 2021 });
      expect(puts[0]!.body).toMatchObject({
        year: '2021',
        licensePlate: 'SUB-123',
        tags: 'daily',
        extraFields,
        identifier: 'Garage',
        useEngineHours: 'true',
        odometerOptional: 'true',
      });
    });

    it('does not write back vehicle data from a stale cache', async () => {
      const vehicles: any[] = [{ ...mockVehicles[0] }];
      const { gateway, puts } = setup({ ...base, fuelConsumed: 12 }, vehicles);
      await gateway.listVehicles();
      vehicles[0] = { ...vehicles[0], licensePlate: 'NEW-456' };
      await gateway.manageVehicles({ action: 'update', vehicleId: 1, year: 2021 });
      expect(puts[0]!.body.licensePlate).toBe('NEW-456');

      await gateway.listVehicles();
      vehicles[0] = { ...vehicles[0], isElectric: true };
      await expect(
        gateway.manageRecords({ recordType: 'gas', action: 'update', id: 55, cost: 1 }),
      ).rejects.toThrow('fuelConsumed is required');
    });

    it('still clears a field explicitly set to an empty value', async () => {
      const { gateway, puts } = setup({ ...base, cost: 10 });
      await gateway.manageRecords({ recordType: 'service', action: 'update', id: 55, notes: '', tags: [], cost: 0 });
      expect(puts[0]!.body).toMatchObject({ notes: '', tags: '', cost: '0', files });
    });

    it('sends nothing when the stored values cannot be read', async () => {
      const missing = setup({ id: 1 });
      await expect(
        missing.gateway.manageRecords({ recordType: 'service', action: 'update', id: 55, cost: 1 }),
      ).rejects.toThrow('service record #55 not found.');
      expect(missing.puts).toHaveLength(0);

      const electric = setup({ ...base, fuelConsumed: 12 }, [{ ...mockVehicles[0], isElectric: true }]);
      await expect(
        electric.gateway.manageRecords({ recordType: 'gas', action: 'update', id: 55, cost: 1 }),
      ).rejects.toThrow('fuelConsumed is required');
      expect(electric.puts).toHaveLength(0);
      await electric.gateway.manageRecords({ recordType: 'gas', action: 'update', id: 55, fuelConsumed: 40 });
      expect(electric.puts[0]!.body).toMatchObject({ fuelConsumed: '40', files });
    });
  });

  it('throws descriptive error on authentication failure (401)', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response('Unauthorized', { status: 401 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'wrong-key',
      fetchFn: mockFetch as any,
    });

    await expect(gateway.listVehicles()).rejects.toThrow(/LubeLogger authentication failed/);
  });

  it('marks readiness as dynamic-auth ready on 401 probe when secret-free', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      fetchFn: mockFetch as any,
    });

    await gateway.initialize();
    const readiness = gateway.getReadiness();
    expect(readiness.ready).toBe(true);
    expect(readiness.serverVersion).toBe('dynamic-auth');
  });

  it('GatewayRegistry reuses cached gateway instance across requests with same credentials', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(mockVehicles), { status: 200 });
    });

    const registry = createGatewayRegistry({
      serverUrl: 'http://test-lubelogger:8383',
      fetchFn: mockFetch as any,
    });

    const gw1 = registry.getGateway({ apiKey: 'user-key-1' });
    const gw2 = registry.getGateway({ apiKey: 'user-key-1' });
    const gwOther = registry.getGateway({ apiKey: 'user-key-2' });
    const gwDefault = registry.getGateway();

    // Reuses same instance for same key
    expect(gw1).toBe(gw2);
    // Distinct instances for different keys
    expect(gw1).not.toBe(gwOther);
    expect(gw1).not.toBe(gwDefault);

    await registry.shutdown();
  });

  it('recalculateOdometer sends HTTP PUT to LubeLogger and handles success', async () => {
    let capturedMethod = '';
    let capturedUrl = '';
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedMethod = init?.method ?? 'GET';
      capturedUrl = url.toString();
      if (capturedMethod !== 'PUT') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      return new Response(JSON.stringify({ success: true, message: 'Odometer Records Adjusted(5)' }), {
        status: 200,
      });
    });

    const gateway = new DefaultLubeLoggerGateway({
      serverUrl: 'http://test-lubelogger:8383',
      apiKey: 'key',
      fetchFn: mockFetch as any,
    });

    const result = await gateway.recalculateOdometer(1);
    expect(result.success).toBe(true);
    expect(capturedMethod).toBe('PUT');
    expect(capturedUrl).toContain('/api/vehicle/odometerrecords/recalculate?vehicleId=1');
  });
});
