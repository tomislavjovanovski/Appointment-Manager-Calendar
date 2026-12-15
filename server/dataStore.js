import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { withFileLock } from './auth/jsonFile.js';
import { findExactPatients } from './patientMatching.js';
import { planPatientImport } from './patientImport.js';

export const DEFAULT_SETTINGS = {
  locale: 'mk',
  blockedSlots: [],
  workingDays: [1, 2, 3, 4, 5],
  startTime: '09:00',
  endTime: '17:00',
  appointmentSizes: {
    half: { duration: 30, label: 'Half Hour' },
    full: { duration: 60, label: 'Full Hour' },
    double: { duration: 120, label: 'Double Hour' },
  },
  breakTime: 15,
  timeSlotMinutes: 30,
  defaultAppointmentType: 'procedure',
  appointmentTypes: {},
  appointmentTypeDurations: {
    consultation: 30,
    'follow-up': 30,
    procedure: 30,
    prevention: 30,
    'prosthetics-orthodontics': 60,
    urgent: 30,
  },
  notifications: {
    emailWebhookUrl: '',
    smsWebhookUrl: '',
    emailNotificationTime: '09:00',
    smsNotificationTime: '09:00',
    enableDayBeforeEmail: true,
    enableSameDayEmail: true,
    enableSameDaySMS: true,
    emailTemplate: '',
    smsTemplate: '',
  },
};

const clone = (value) => JSON.parse(JSON.stringify(value));

const validateTypeDurations = (settings) => {
  const customizations = settings.appointmentTypes;
  if (customizations !== undefined && (
    !customizations || typeof customizations !== 'object' || Array.isArray(customizations) ||
    Object.entries(customizations).some(([id, value]) =>
      !/^[a-z][a-z0-9-]{0,79}$/.test(id) || ['constructor', 'prototype', 'other'].includes(id) ||
      !value || typeof value !== 'object' || Array.isArray(value) ||
      !/^#[0-9a-f]{6}$/i.test(value.color) ||
      (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100)) ||
      (!Object.hasOwn(DEFAULT_SETTINGS.appointmentTypeDurations, id) && value.name === undefined))
  )) {
    const error = new Error('Appointment types must have a valid ID, a name up to 100 characters, and a six-digit hex color.');
    error.statusCode = 400;
    throw error;
  }
  const isKnownType = (type) => typeof type === 'string' && (
    Object.hasOwn(DEFAULT_SETTINGS.appointmentTypeDurations, type) ||
    Object.hasOwn(customizations ?? {}, type)
  );
  if (settings.defaultAppointmentType !== undefined &&
      !isKnownType(settings.defaultAppointmentType)) {
    const error = new Error('Default appointment type must be a known appointment type.');
    error.statusCode = 400;
    throw error;
  }
  const durations = settings.appointmentTypeDurations;
  if (durations === undefined) return;
  if (!durations || typeof durations !== 'object' || Array.isArray(durations) ||
      Object.entries(durations).some(([type, duration]) =>
        !isKnownType(type) ||
        ![30, 45, 60, 90, 120].includes(duration))) {
    const error = new Error('Appointment type defaults must use a known type and a duration of 30, 45, 60, 90, or 120 minutes.');
    error.statusCode = 400;
    throw error;
  }
};

const validateBrandLogo = (settings) => {
  const logo = settings.logoDataUrl;
  if (logo === undefined || logo === '') return;
  if (typeof logo !== 'string' || logo.length > 180_000 ||
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo) ||
      Buffer.from(logo.slice(logo.indexOf(',') + 1), 'base64').length > 128 * 1024) {
    const error = new Error('Logo must be a PNG, JPEG, or WebP image up to 128 KB.');
    error.statusCode = 400;
    throw error;
  }
};

const mergeSettings = (partial = {}) => ({
  ...DEFAULT_SETTINGS,
  ...partial,
  appointmentTypes: { ...partial.appointmentTypes },
  locale: partial.locale === 'en' ? 'en' : 'mk',
  blockedSlots: Array.isArray(partial.blockedSlots) ? partial.blockedSlots : [],
  appointmentTypeDurations: {
    ...DEFAULT_SETTINGS.appointmentTypeDurations,
    ...partial.appointmentTypeDurations,
  },
  appointmentSizes: {
    half: {
      ...DEFAULT_SETTINGS.appointmentSizes.half,
      ...partial.appointmentSizes?.half,
    },
    full: {
      ...DEFAULT_SETTINGS.appointmentSizes.full,
      ...partial.appointmentSizes?.full,
    },
    double: {
      ...DEFAULT_SETTINGS.appointmentSizes.double,
      ...partial.appointmentSizes?.double,
    },
  },
  notifications: {
    ...DEFAULT_SETTINGS.notifications,
    ...partial.notifications,
  },
});

async function fileRevision(file) {
  const { dev, ino, size, mtimeNs, ctimeNs, birthtimeNs } = await fs.stat(file, { bigint: true });
  return createHash('sha256').update([dev, ino, size, mtimeNs, ctimeNs, birthtimeNs].join(':')).digest('hex');
}

function assertSlotAvailable(start, end, appointments, original, blockedSlots) {
  const overlaps = (slot) => {
    const from = Date.parse(slot?.startTime ?? slot?.start);
    const to = Date.parse(slot?.endTime ?? slot?.end);
    return from < to && start < to && from < end;
  };
  if (blockedSlots.some(overlaps) ||
      appointments.some((other) => other !== original && other?.status !== 'cancelled' && overlaps(other))) {
    const error = new Error('This time range is no longer available.');
    error.statusCode = 409;
    throw error;
  }
}

export function createDataStore({
  dataDir,
  patientsFile,
  appointmentsFile,
  settingsFile,
  googleTokensFile,
}) {
  const writeLocks = new Map();
  const fileCache = new Map();

  const ensureDataDir = async () => {
    await fs.mkdir(dataDir, { recursive: true });
  };

  const ensureJsonFile = async (filePath, defaultValue) => {
    try {
      await fs.access(filePath);
    } catch (error) {
      // Only create a default file when it is genuinely missing. Any other error (permissions,
      // too many open files, I/O) must surface instead of risking an overwrite of real data.
      if (error?.code !== 'ENOENT') throw error;
      await ensureDataDir();
      try {
        await fs.writeFile(filePath, JSON.stringify(defaultValue, null, 2), { encoding: 'utf8', flag: 'wx' });
      } catch (writeError) {
        if (writeError?.code !== 'EEXIST') throw writeError;
      }
    }
  };

  const recoverCorruptFile = async (filePath, defaultValue, error) => {
    const backupPath = `${filePath}.corrupt-${Date.now()}`;
    try {
      await fs.rename(filePath, backupPath);
    } catch {
      // Ignore backup failures and still try to restore a valid file.
    }
    await fs.writeFile(filePath, JSON.stringify(defaultValue, null, 2), 'utf8');
    fileCache.delete(filePath);
    console.error(`Recovered corrupt JSON file at ${filePath}`, error);
    return clone(defaultValue);
  };

  const readJsonFile = async (filePath, defaultValue) => {
    await ensureJsonFile(filePath, defaultValue);
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const cached = fileCache.get(filePath);
      if (cached?.raw === raw) return clone(cached.value);
      if (!raw.trim()) {
        fileCache.set(filePath, { raw, value: clone(defaultValue) });
        return clone(defaultValue);
      }
      const value = JSON.parse(raw);
      fileCache.set(filePath, { raw, value: clone(value) });
      return clone(value);
    } catch (error) {
      if (error instanceof SyntaxError) {
        return recoverCorruptFile(filePath, defaultValue, error);
      }
      throw error;
    }
  };

  const queueWrite = async (filePath, writer) => {
    const previous = writeLocks.get(filePath) ?? Promise.resolve();
    const next = previous.then(writer, writer);
    writeLocks.set(filePath, next.catch(() => {}));
    return next;
  };

  const writeJsonFile = async (filePath, value) => {
    fileCache.delete(filePath);
    await queueWrite(filePath, async () => {
      await ensureDataDir();
      const tempFile = path.join(
        path.dirname(filePath),
        `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
      );
      await fs.writeFile(tempFile, JSON.stringify(value, null, 2), 'utf8');
      await fs.rename(tempFile, filePath);
      fileCache.delete(filePath);
    });
  };

  const readPatients = async () => {
    const patients = await readJsonFile(patientsFile, []);
    return Array.isArray(patients) ? patients : [];
  };

  const readAppointments = async () => {
    const appointments = await readJsonFile(appointmentsFile, []);
    return Array.isArray(appointments) ? appointments : [];
  };

  const readSettings = async () => mergeSettings(await readJsonFile(settingsFile, DEFAULT_SETTINGS));

  // A block may race a booking in either order. Don't revalidate legacy blocks
  // when an unrelated preference changes or the user removes a block.
  const persistSettings = async (current, next) => {
    const rangeKey = (slot) => `${Date.parse(slot?.startTime)}:${Date.parse(slot?.endTime)}`;
    const existing = new Set(current.blockedSlots.map(rangeKey));
    let appointments;
    for (const slot of next.blockedSlots) {
      if (existing.has(rangeKey(slot))) continue;
      const start = Date.parse(slot?.startTime);
      const end = Date.parse(slot?.endTime);
      if (!(start < end)) continue;
      appointments ??= await readAppointments();
      assertSlotAvailable(start, end, appointments, undefined, []);
    }
    await writeJsonFile(settingsFile, next);
    return next;
  };

  const mergeJournalFile = path.join(dataDir, 'patient-merge-pending.json');
  const recoverPatientMerge = async () => {
    let raw;
    try {
      raw = await fs.readFile(mergeJournalFile, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    // Keep the journal until both files are persisted, so interrupted merges can be replayed.
    const { patients, appointments } = JSON.parse(raw);
    if (!Array.isArray(patients) || !Array.isArray(appointments)) {
      throw new Error('Invalid patient merge journal.');
    }
    await writeJsonFile(appointmentsFile, appointments);
    await writeJsonFile(patientsFile, patients);
    await fs.unlink(mergeJournalFile);
  };

  const validateAppointment = (input, patients, settings, notBefore, appointments, original) => {
    const patientId = String(input.patientId ?? '').trim();
    const title = String(input.title ?? '').trim();
    const startTime = String(input.startTime ?? '').trim();
    const endTime = String(input.endTime ?? '').trim();
    const duration = Number(input.duration ?? 30);
    const type = String(input.type ?? 'consultation');
    const status = String(input.status ?? 'scheduled');
    const patient = patients.find((candidate) => candidate.id === patientId);

    if (!title) {
      const error = new Error('Appointment title is required.');
      error.statusCode = 400;
      throw error;
    }
    if (!patient) {
      const error = new Error('A valid patient is required for an appointment.');
      error.statusCode = 400;
      throw error;
    }
    if (!Number.isFinite(new Date(startTime).getTime()) || !Number.isFinite(new Date(endTime).getTime())) {
      const error = new Error('Appointment start and end times must be valid dates.');
      error.statusCode = 400;
      throw error;
    }
    if (new Date(endTime).getTime() <= new Date(startTime).getTime()) {
      const error = new Error('Appointment end time must be after its start time.');
      error.statusCode = 400;
      throw error;
    }
    const unchangedSchedule = original &&
      Date.parse(startTime) === Date.parse(original.startTime) &&
      Date.parse(endTime) === Date.parse(original.endTime) &&
      duration === Number(original.duration ?? 30);
    if (!unchangedSchedule && Date.parse(startTime) < notBefore) {
      const error = new Error('Appointments cannot be scheduled in the past.');
      error.statusCode = 400;
      throw error;
    }
    if (![30, 45, 60, 90, 120].includes(duration)) {
      const error = new Error('Appointment duration must be 30, 45, 60, 90, or 120 minutes.');
      error.statusCode = 400;
      throw error;
    }
    if (!Object.hasOwn(DEFAULT_SETTINGS.appointmentTypeDurations, type) &&
        !Object.hasOwn(settings.appointmentTypes, type)) {
      const error = new Error('Appointment type is invalid.');
      error.statusCode = 400;
      throw error;
    }
    if (!['scheduled', 'completed', 'cancelled', 'no-show'].includes(status)) {
      const error = new Error('Appointment status is invalid.');
      error.statusCode = 400;
      throw error;
    }

    // API writes supply a cutoff; direct historical imports can contain overlapping visits.
    const reactivating = original?.status === 'cancelled' && Date.parse(startTime) >= notBefore;
    if (Number.isFinite(notBefore) && status !== 'cancelled' && (!unchangedSchedule || reactivating)) {
      assertSlotAvailable(Date.parse(startTime), Date.parse(endTime), appointments, original, settings.blockedSlots);
    }

    return {
      patientId,
      patientName: `${patient.firstName ?? ''} ${patient.lastName ?? ''}`.trim(),
      title,
      startTime,
      endTime,
      duration,
      type,
      status,
    };
  };

  const sortByLastAppointment = (first, second) => {
    const firstTime = first.lastAppointmentAt === null ? -Infinity : Date.parse(first.lastAppointmentAt);
    const secondTime = second.lastAppointmentAt === null ? -Infinity : Date.parse(second.lastAppointmentAt);
    if (firstTime === secondTime) return 0;
    return secondTime > firstTime ? 1 : -1;
  };

  const getPatientActivity = async () => {
    const [patients, appointments] = await Promise.all([readPatients(), readAppointments()]);
    const activity = new Map();
    for (const appointment of appointments) {
      const summary = activity.get(appointment.patientId) ?? { appointmentCount: 0, lastAppointmentAt: null };
      summary.appointmentCount += 1;
      const date = appointment.startTime ?? appointment.date;
      const timestamp = Date.parse(date);
      if (Number.isFinite(timestamp) &&
          (summary.lastAppointmentAt === null || timestamp > Date.parse(summary.lastAppointmentAt))) {
        summary.lastAppointmentAt = date;
      }
      activity.set(appointment.patientId, summary);
    }
    return patients.map((patient) => ({
      ...patient,
      ...(activity.get(patient.id) ?? { appointmentCount: 0, lastAppointmentAt: null }),
    }));
  };

  const store = {
    async initialize() {
      await Promise.all([
        ensureJsonFile(patientsFile, []),
        ensureJsonFile(appointmentsFile, []),
        ensureJsonFile(settingsFile, DEFAULT_SETTINGS),
      ]);
      await Promise.all([
        readPatients(),
        readAppointments(),
        readSettings(),
      ]);
      await recoverPatientMerge();
    },

    async getPatients() {
      return readPatients();
    },

    async getPatientDirectory() {
      return (await getPatientActivity()).sort(sortByLastAppointment);
    },

    async getPatientPage({ page = 1, search = '' } = {}) {
      if (!Number.isSafeInteger(page) || page < 1 || typeof search !== 'string' || search.length > 200) {
        const error = new Error('Patient page must be a positive integer and search must be at most 200 characters.');
        error.statusCode = 400;
        throw error;
      }
      const query = search.trim().toLowerCase();
      const directory = await getPatientActivity();
      const matches = query ? directory.filter((patient) =>
        [`${patient.firstName ?? ''} ${patient.lastName ?? ''}`, patient.email, patient.phone, patient.embg]
          .some((value) => String(value ?? '').toLowerCase().includes(query))
      ) : directory;
      matches.sort(sortByLastAppointment);
      const pageSize = 100;
      const total = matches.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const currentPage = Math.min(page, totalPages);
      return {
        patients: matches.slice((currentPage - 1) * pageSize, currentPage * pageSize),
        page: currentPage,
        pageSize,
        total,
        totalPages,
        patientsWithVisits: matches.filter((patient) => patient.appointmentCount > 0).length,
        totalAppointments: matches.reduce((total, patient) => total + patient.appointmentCount, 0),
      };
    },

    async getPatientSummary() {
      const patients = await readPatients();
      const now = new Date();
      return {
        total: patients.length,
        newThisMonth: patients.filter((patient) => {
          const created = new Date(patient.createdAt);
          return created.getFullYear() === now.getFullYear() && created.getMonth() === now.getMonth();
        }).length,
      };
    },

    async createPatient(input) {
      const patients = await readPatients();
      const firstName = String(input.firstName ?? '').trim();
      const lastName = String(input.lastName ?? '').trim();
      if (!firstName) {
        const error = new Error('First name is required.');
        error.statusCode = 400;
        throw error;
      }
      const email = String(input.email ?? '').trim().toLowerCase();
      const embg = input.embg == null ? '' : String(input.embg).trim();
      if (embg && !/^\d{13}$/.test(embg)) {
        const error = new Error('EMBG must contain exactly 13 digits.');
        error.statusCode = 400;
        throw error;
      }
      if (embg && patients.some((patient) => patient.embg === embg)) {
        const error = new Error('A patient with this EMBG already exists.');
        error.statusCode = 409;
        throw error;
      }
      if (email && patients.some((patient) => String(patient.email ?? '').trim().toLowerCase() === email)) {
        const error = new Error('A patient with this email already exists.');
        error.statusCode = 409;
        throw error;
      }

      const patient = {
        id: randomUUID(),
        createdAt: input.createdAt ?? new Date().toISOString(),
        firstName,
        lastName,
        ...(embg ? { embg } : {}),
        email: String(input.email ?? '').trim(),
        phone: String(input.phone ?? '').trim(),
        dateOfBirth: String(input.dateOfBirth ?? ''),
        address: String(input.address ?? ''),
        emergencyContact: String(input.emergencyContact ?? ''),
        notes: String(input.notes ?? ''),
      };

      patients.push(patient);
      await writeJsonFile(patientsFile, patients);
      return patient;
    },

    async previewPatientImport(rows) {
      const patients = await readPatients();
      const entries = planPatientImport(patients, rows);
      const revision = createHash('sha256').update(JSON.stringify({ patients, rows })).digest('hex');
      return { entries, revision, currentCount: patients.length };
    },

    async importPatients(rows, revision) {
      const preview = await store.previewPatientImport(rows);
      if (typeof revision !== 'string' || revision !== preview.revision) {
        const error = new Error('Patient data changed. Review the file again before importing.');
        error.statusCode = 409;
        throw error;
      }
      const patients = await readPatients();
      const result = { added: 0, updated: 0, unchanged: 0, review: 0, duplicate: 0 };
      for (const entry of preview.entries) {
        if (entry.status === 'new') {
          const [firstName, ...surname] = entry.name.split(' ');
          patients.push({
            id: randomUUID(), createdAt: new Date().toISOString(),
            firstName, lastName: surname.join(' '), embg: entry.embg,
            address: entry.address, email: '', phone: '', dateOfBirth: entry.dateOfBirth, emergencyContact: '', notes: '',
            ...(entry.registrationDate ? { registrationDate: entry.registrationDate } : {}),
          });
          result.added++;
        } else if (entry.status === 'update') {
          const patient = patients.find((item) => item.id === entry.patient.id);
          Object.assign(patient, entry.changes);
          result.updated++;
        } else {
          result[entry.status]++;
        }
      }
      if (result.added || result.updated) await writeJsonFile(patientsFile, patients);
      return result;
    },

    async resolvePatient(input) {
      const patients = await readPatients();
      const matches = findExactPatients(patients, input);
      if (matches.length > 1) {
        const error = new Error('Several patients match this name. Select an existing patient before saving.');
        error.statusCode = 409;
        throw error;
      }
      if (matches.length === 1) return { patient: matches[0], reused: true };
      return { patient: await store.createPatient(input), reused: false };
    },

    async mergePatients(targetId, sourceIds) {
      if (typeof targetId !== 'string' || !Array.isArray(sourceIds) || !sourceIds.length ||
          sourceIds.some((id) => typeof id !== 'string' || !id || id === targetId) ||
          new Set(sourceIds).size !== sourceIds.length) {
        const error = new Error('Choose a patient to keep and distinct patients to merge into it.');
        error.statusCode = 400;
        throw error;
      }
      const patients = await readPatients();
      const appointments = await readAppointments();
      const target = patients.find((patient) => patient.id === targetId);
      const sources = sourceIds.map((id) => patients.find((patient) => patient.id === id));
      if (!target || sources.some((patient) => !patient)) {
        const error = new Error('One or more patients no longer exist. Reload the patient list.');
        error.statusCode = 404;
        throw error;
      }
      if (new Set([target, ...sources].map((patient) => patient.embg).filter(Boolean)).size > 1) {
        const error = new Error('Patients with different EMBGs cannot be merged.');
        error.statusCode = 409;
        throw error;
      }
      const merged = { ...target };
      const notes = [String(target.notes ?? '').trim()].filter(Boolean);
      for (const source of sources) {
        const conflicts = [];
        for (const field of ['firstName', 'lastName', 'embg', 'email', 'phone', 'dateOfBirth', 'address', 'registrationDate', 'emergencyContact']) {
          const value = String(source[field] ?? '').trim();
          if (!String(merged[field] ?? '').trim()) merged[field] = value;
          else if (value && value !== String(merged[field]).trim()) conflicts.push(`${field}: ${value}`);
        }
        const sourceNotes = String(source.notes ?? '').trim();
        if (sourceNotes) conflicts.push(`notes: ${sourceNotes}`);
        if (conflicts.length) {
          notes.push(`[Merged patient ${source.id}: ${source.firstName} ${source.lastName}]\n${conflicts.join('\n')}`);
        }
      }
      merged.notes = notes.join('\n\n');
      const patientName = `${merged.firstName} ${merged.lastName}`.trim();
      const affectedIds = new Set([targetId, ...sourceIds]);
      const nextAppointments = appointments.map((appointment) =>
        affectedIds.has(appointment.patientId) ? { ...appointment, patientId: targetId, patientName } : appointment);
      const nextPatients = patients.filter((patient) => !sourceIds.includes(patient.id))
        .map((patient) => patient.id === targetId ? merged : patient);
      await writeJsonFile(mergeJournalFile, { patients: nextPatients, appointments: nextAppointments });
      await recoverPatientMerge();
      return merged;
    },

    async updatePatient(id, updates) {
      const patients = await readPatients();
      const appointments = await readAppointments();
      const index = patients.findIndex((patient) => patient.id === id);
      if (index === -1) {
        const error = new Error('Patient not found.');
        error.statusCode = 404;
        throw error;
      }
      if (updates.embg !== undefined) {
        const embg = String(updates.embg ?? '').trim();
        if (embg && !/^\d{13}$/.test(embg)) {
          const error = new Error('EMBG must contain exactly 13 digits.');
          error.statusCode = 400;
          throw error;
        }
        if (embg && patients.some((patient) => patient.id !== id && patient.embg === embg)) {
          const error = new Error('A patient with this EMBG already exists.');
          error.statusCode = 409;
          throw error;
        }
        updates = { ...updates, embg };
      }

      const nextEmail = updates.email == null
        ? String(patients[index].email ?? '').trim().toLowerCase()
        : String(updates.email).trim().toLowerCase();
      if (
        nextEmail &&
        patients.some((patient, patientIndex) => patientIndex !== index && String(patient.email ?? '').trim().toLowerCase() === nextEmail)
      ) {
        const error = new Error('A patient with this email already exists.');
        error.statusCode = 409;
        throw error;
      }

      const nextFirstName = updates.firstName == null ? patients[index].firstName : String(updates.firstName).trim();
      const nextLastName = updates.lastName == null ? patients[index].lastName : String(updates.lastName).trim();
      if (!nextFirstName) {
        const error = new Error('First name is required.');
        error.statusCode = 400;
        throw error;
      }

      patients[index] = {
        ...patients[index],
        ...updates,
        firstName: nextFirstName,
        lastName: nextLastName,
        id: patients[index].id,
        createdAt: patients[index].createdAt,
      };

      const patientName = `${patients[index].firstName ?? ''} ${patients[index].lastName ?? ''}`.trim();
      const nextAppointments = appointments.map((appointment) =>
        appointment.patientId === id
          ? { ...appointment, patientName }
          : appointment
      );

      await writeJsonFile(patientsFile, patients);
      await writeJsonFile(appointmentsFile, nextAppointments);
      return patients[index];
    },

    async deletePatient(id) {
      const patients = await readPatients();
      const appointments = await readAppointments();
      const nextPatients = patients.filter((patient) => patient.id !== id);

      if (nextPatients.length === patients.length) {
        const error = new Error('Patient not found.');
        error.statusCode = 404;
        throw error;
      }

      const nextAppointments = appointments.filter((appointment) => appointment.patientId !== id);

      await writeJsonFile(patientsFile, nextPatients);
      await writeJsonFile(appointmentsFile, nextAppointments);
    },

    async getScheduleRevision() {
      const [appointmentsRevision, settingsRevision] = await Promise.all([
        fileRevision(appointmentsFile), fileRevision(settingsFile),
      ]);
      return { appointmentsRevision, settingsRevision };
    },

    async getAppointments() {
      return readAppointments();
    },

    async createAppointment(input, notBefore = -Infinity) {
      const [appointments, patients, settings] = await Promise.all([readAppointments(), readPatients(), readSettings()]);
      const details = validateAppointment(input, patients, settings, notBefore, appointments);
      const appointment = {
        id: randomUUID(),
        createdAt: input.createdAt ?? new Date().toISOString(),
        ...details,
        notes: String(input.notes ?? ''),
      };

      appointments.push(appointment);
      await writeJsonFile(appointmentsFile, appointments);
      return appointment;
    },

    async updateAppointment(id, updates, notBefore = -Infinity) {
      const [appointments, patients, settings] = await Promise.all([readAppointments(), readPatients(), readSettings()]);
      const index = appointments.findIndex((appointment) => appointment.id === id);
      if (index === -1) {
        const error = new Error('Appointment not found.');
        error.statusCode = 404;
        throw error;
      }

      if (Object.hasOwn(updates, 'documentationReviewedAt') &&
          (typeof updates.documentationReviewedAt !== 'string' ||
           !Number.isFinite(Date.parse(updates.documentationReviewedAt)))) {
        const error = new Error('Documentation review time must be a valid timestamp.');
        error.statusCode = 400;
        throw error;
      }
      const details = validateAppointment({ ...appointments[index], ...updates }, patients, settings, notBefore, appointments, appointments[index]);
      appointments[index] = {
        ...appointments[index],
        ...updates,
        ...details,
        id: appointments[index].id,
        createdAt: appointments[index].createdAt,
      };

      await writeJsonFile(appointmentsFile, appointments);
      return appointments[index];
    },

    async deleteAppointment(id) {
      const appointments = await readAppointments();
      const nextAppointments = appointments.filter((appointment) => appointment.id !== id);

      if (nextAppointments.length === appointments.length) {
        const error = new Error('Appointment not found.');
        error.statusCode = 404;
        throw error;
      }

      await writeJsonFile(appointmentsFile, nextAppointments);
    },

    async getSettings() {
      return readSettings();
    },

    async saveSettings(nextSettings) {
      validateBrandLogo(nextSettings);
      const current = await readSettings();
      const settings = mergeSettings({
        ...nextSettings,
        appointmentTypes: { ...current.appointmentTypes, ...nextSettings.appointmentTypes },
        appointmentTypeDurations: { ...current.appointmentTypeDurations, ...nextSettings.appointmentTypeDurations },
      });
      // Validate the supplied map too: spreading null or an array would hide invalid input.
      if (nextSettings.appointmentTypes !== undefined) {
        validateTypeDurations({ appointmentTypes: nextSettings.appointmentTypes });
      }
      validateTypeDurations({ ...nextSettings, appointmentTypes: settings.appointmentTypes });
      return persistSettings(current, settings);
    },

    async updateSettings(partialSettings) {
      validateBrandLogo(partialSettings);
      if (partialSettings.appointmentTypes !== undefined) {
        validateTypeDurations({ appointmentTypes: partialSettings.appointmentTypes });
      }
      const current = await readSettings();
      const next = mergeSettings({
        ...current,
        ...partialSettings,
        appointmentTypes: { ...current.appointmentTypes, ...partialSettings.appointmentTypes },
        appointmentTypeDurations: {
          ...current.appointmentTypeDurations,
          ...partialSettings.appointmentTypeDurations,
        },
        appointmentSizes: {
          ...current.appointmentSizes,
          ...partialSettings.appointmentSizes,
        },
        notifications: {
          ...current.notifications,
          ...partialSettings.notifications,
        },
      });
      validateTypeDurations({ ...partialSettings, appointmentTypes: next.appointmentTypes });
      return persistSettings(current, next);
    },

    async getGoogleTokens() {
      return readJsonFile(googleTokensFile, null);
    },

    async saveGoogleTokens(tokens) {
      await writeJsonFile(googleTokensFile, tokens);
      return tokens;
    },

    async deleteGoogleTokens() {
      await fs.unlink(googleTokensFile).catch(() => {});
    },
  };

  // One shared lock covers the reads, validation and replacement, including indirect
  // appointment writes from patient edits and merge recovery in other Passenger workers.
  const result = { ...store };
  for (const method of ['initialize', 'createPatient', 'resolvePatient', 'mergePatients', 'importPatients', 'updatePatient', 'deletePatient',
    'createAppointment', 'updateAppointment', 'deleteAppointment', 'saveSettings', 'updateSettings']) {
    result[method] = (...args) => withFileLock(appointmentsFile, async () => {
      if (method !== 'initialize') await recoverPatientMerge();
      return store[method](...args);
    }, { staleMs: Infinity });
  }
  return result;
}
