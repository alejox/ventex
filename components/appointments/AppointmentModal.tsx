"use client";

import { useState, useEffect, useCallback, useId, useMemo, useRef, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, ChevronDown, Phone, Scissors, User, UserPlus } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { QuickCustomerModal } from "./QuickCustomerModal";
import { toast } from "sonner";
import { useAppointmentsStore } from "@/stores/appointments.store";
import { useCustomersStore } from "@/stores/customers.store";
import { useServicesStore } from "@/stores/services.store";
import { useStaffStore } from "@/stores/staff.store";
import { useSettingsStore } from "@/stores/settings.store";
import { useProfile } from "@/components/ProfileProvider";
import { Select } from "@/components/ui/Select";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { whatsappUrl, toWhatsappNumber } from "@/config/contact";
import type {
  Appointment,
  NewAppointmentInput,
} from "@/services/appointments.service";
import { toISODate, formatDateOnly } from "@/lib/date";
import { businessNow } from "@/lib/tz";
import { formatAppointmentTime, type TimeFormat } from "@/lib/time";
import { DateTimeDialog, DateTimeField } from "./DateTimeField";
import { conflictsFor, pickStaff, type BusyAppointment } from "@/lib/appointment-availability";
import { defaultAppointmentStaffId, ownAgendaStaffId } from "@/lib/agenda-privacy";
import { useFormatMoney } from "@/lib/useMoney";
import { currentAppointment } from "@/lib/appointment-state";
import { buildCancelNoticeMessage } from "@/lib/appointment-cancel-message";
import { businessDisplayName } from "@/services/promos.service";
import { canMarkNoShow } from "@/lib/appointment-status";
import { buildReminderMessage, canRemind } from "@/lib/appointment-reminder";

/**
 * Mensaje de confirmación ya redactado para el cliente.
 *
 * La fecha va por `formatDateOnly`: `new Date("2026-08-05")` la interpreta como
 * medianoche UTC y, en Colombia (UTC-5), se muestra como el día anterior.
 * Confirmarle a alguien el día equivocado es peor que no confirmarle nada.
 */
function buildConfirmationMessage({
  customerName,
  serviceName,
  date,
  startTime,
  timeFormat,
}: {
  customerName: string;
  serviceName: string;
  date: string;
  startTime: string;
  timeFormat: TimeFormat;
}): string {
  const readableDate = date
    ? formatDateOnly(date, { weekday: "long", day: "numeric", month: "long" })
    : date;

  const firstName = customerName.trim().split(" ")[0];
  const greeting = firstName ? `Hola ${firstName}` : "Hola";
  const what = serviceName ? ` de ${serviceName}` : "";

  return `${greeting}, te confirmamos tu cita${what} para el ${readableDate} a las ${formatAppointmentTime(startTime, timeFormat)}. ¡Te esperamos!`;
}

interface AppointmentModalProps {
  open: boolean;
  onClose: () => void;
  selectedDate?: Date;
  appointment?: Appointment | null;
  defaultStartTime?: string;
  /** Cita nueva tocada en la columna de una persona (Día por persona): arranca asignada a ella. */
  defaultStaffId?: string | null;
}

const EMPTY_FORM: NewAppointmentInput = {
  customer_id: null,
  service_id: null,
  staff_id: null,
  title: "",
  description: "",
  service_type: "",
  vehicle_plate: "",
  vehicle_model: "",
  appointment_date: "",
  start_time: "09:00",
  end_time: "10:00",
  notes: "",
};

/** Suma minutos a "HH:MM" (tope 23:59) para calcular la hora de fin. */
const addMinutes = (time: string, mins: number) => {
  const [h, m] = time.split(":").map(Number);
  const total = Math.min(h * 60 + m + mins, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/** Estado inicial del formulario: la cita que se edita, o una nueva sembrada. */
function buildInitialForm(
  appointment: Appointment | null | undefined,
  selectedDate: Date | undefined,
  defaultStartTime: string | undefined,
  /** Business "today" ('YYYY-MM-DD'), used when no day was picked. */
  today: string,
): NewAppointmentInput {
  if (appointment) {
    return {
      customer_id: appointment.customer_id,
      service_id: appointment.service_id,
      staff_id: appointment.staff_id,
      title: appointment.title,
      description: appointment.description || "",
      service_type: appointment.service_type || "",
      vehicle_plate: appointment.vehicle_plate || "",
      vehicle_model: appointment.vehicle_model || "",
      appointment_date: appointment.appointment_date,
      start_time: appointment.start_time.slice(0, 5),
      end_time: appointment.end_time.slice(0, 5),
      notes: appointment.notes || "",
    };
  }

  return {
    ...EMPTY_FORM,
    appointment_date: selectedDate ? toISODate(selectedDate) : today,
    start_time: defaultStartTime || "09:00",
    end_time: defaultStartTime ? addMinutes(defaultStartTime, 60) : "10:00",
  };
}

const STATUS_OPTIONS = [
  { value: "pending", label: "Pendiente", color: "bg-warning/10 text-warning border-warning/20" },
  { value: "confirmed", label: "Confirmada", color: "bg-primary/10 text-primary border-primary/20" },
  { value: "completed", label: "Completada", color: "bg-success/10 text-success border-success/20" },
  { value: "cancelled", label: "Cancelada", color: "bg-error-container/20 text-error-dim border-error-container/30" },
  { value: "no_show", label: "No vino", color: "bg-tertiary-container/30 text-on-tertiary-container border-tertiary/30" },
];

/** Iniciales para el avatar del encabezado ("Ana María Pérez" → "AM"). */
function initialsOf(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => word[0] ?? "").join("").toUpperCase();
}

/**
 * Los tres desplegables del modal ("Notas y detalles opcionales", "Personalizar
 * título", "Más acciones") comparten estilo: sin el triángulo nativo y con un
 * chevron que gira al abrir.
 */
const SUMMARY_CLASS =
  "flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-xl text-sm font-semibold text-on-surface-variant transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-ink [&::-webkit-details-marker]:hidden";

function SummaryChevron() {
  return <ChevronDown size={16} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180" />;
}

const SECTION_ACTION_CLASS =
  "inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-primary-ink hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-ink";

/** Bloque del formulario sobre superficie tintada, con ícono y rótulo. */
function FormSection({ icon, title, action, children }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="rounded-2xl bg-surface-container-low p-4">
      <div className="mb-3 flex min-h-8 items-center justify-between gap-2">
        <h3 id={headingId} className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-on-surface-variant">
          <span aria-hidden="true" className="text-primary-ink">{icon}</span>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function AppointmentModal(props: AppointmentModalProps) {
  if (!props.open) return null;
  // Cerrar desmonta el cuerpo, así que cada apertura arranca con estado limpio:
  // el formulario se siembra en `useState` desde las props y no hace falta un
  // efecto que lo copie (que además disparaba renders en cascada).
  return <AppointmentModalBody {...props} />;
}

function AppointmentModalBody({
  onClose,
  selectedDate,
  appointment,
  defaultStartTime,
  defaultStaffId = null,
}: AppointmentModalProps) {
  const fmtMoney = useFormatMoney();
  const timeZone = useAppointmentsStore((s) => s.timeZone);
  const ensureTimeZone = useAppointmentsStore((s) => s.ensureTimeZone);
  useEffect(() => { void ensureTimeZone(); }, [ensureTimeZone]);
  // "Ahora" al abrir el modal, leído en el reloj del NEGOCIO: decide si la cita
  // ya empezó ("No vino", recordatorio) y qué día es "hoy" en el encabezado.
  const [openedInstant] = useState(() => new Date());
  const openedAt = useMemo(() => businessNow(timeZone, openedInstant), [timeZone, openedInstant]);
  const submitting = useAppointmentsStore((s) => s.submitting);
  const addAppointment = useAppointmentsStore((s) => s.addAppointment);
  const updateAppointment = useAppointmentsStore((s) => s.updateAppointment);
  const updateStatus = useAppointmentsStore((s) => s.updateStatus);
  const deleteAppointment = useAppointmentsStore((s) => s.deleteAppointment);
  const customers = useCustomersStore((s) => s.customers);
  const fetchCustomers = useCustomersStore((s) => s.fetchCustomers);
  const fetchCustomer = useCustomersStore((s) => s.fetchCustomer);
  const services = useServicesStore((s) => s.services);
  const fetchServices = useServicesStore((s) => s.fetchServices);
  const staff = useStaffStore((s) => s.staff);
  const fetchStaff = useStaffStore((s) => s.fetchStaff);
  const profile = useProfile();
  const timeFormat = useSettingsStore((s) => s.settings?.time_format ?? "12");
  const settingsBusinessName = useSettingsStore((s) => s.settings?.business_profile?.businessName);
  const isCarWash = profile?.businessType === "lavaautos";
  const isWorker = profile?.isWorker ?? false;
  // Un trabajador (no admin) solo agenda para sí mismo: la base rechaza
  // cualquier cita de otra persona, así que el formulario ni lo ofrece.
  const lockedStaffId = ownAgendaStaffId(profile);

  // Cita nueva: "Asignado a" arranca en la ficha propia (si está en el equipo
  // activo), para cualquier rol. Editar nunca cambia la persona.
  const defaultStaffFor = (current: string | null) =>
    lockedStaffId && !appointment
      ? lockedStaffId
      : defaultAppointmentStaffId({ staffId: profile?.staffId, staffList: staff, isEditing: Boolean(appointment), current });
  const [form, setForm] = useState<NewAppointmentInput>(() => {
    const initial = buildInitialForm(appointment, selectedDate, defaultStartTime, openedAt.date);
    const chosen = !appointment && !lockedStaffId && defaultStaffId ? defaultStaffId : null;
    return { ...initial, staff_id: chosen ?? defaultStaffFor(initial.staff_id) };
  });
  const [customTitle, setCustomTitle] = useState(Boolean(appointment));
  const [savedForm, setSavedForm] = useState(form);
  // El equipo puede cargar después de abrir el modal: el default se aplica UNA
  // vez, al llegar, y solo si nadie eligió todavía (ajuste en render, sin efecto).
  const [staffDefaultApplied, setStaffDefaultApplied] = useState(staff.length > 0 || Boolean(appointment));
  if (!staffDefaultApplied && staff.length > 0) {
    setStaffDefaultApplied(true);
    if (!form.staff_id) {
      const next = defaultStaffFor(null);
      if (next) {
        setForm({ ...form, staff_id: next });
        if (!savedForm.staff_id) setSavedForm({ ...savedForm, staff_id: next });
      }
    }
  }
  const [saving, setSaving] = useState(false);
  const busy = submitting || saving;
  const dirty = JSON.stringify(form) !== JSON.stringify(savedForm);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const businessHours = useAppointmentsStore((s) => s.businessHours);
  const fetchBusinessHours = useAppointmentsStore((s) => s.fetchBusinessHours);
  useEffect(() => { void fetchBusinessHours(); }, [fetchBusinessHours]);
  /** "Mover a…": abre el selector de fecha y hora y guarda al elegir. */
  const [moveOpen, setMoveOpen] = useState(false);
  const dialogRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
  }, []);
  const [error, setError] = useState("");
  const isEditing = !!appointment;

  const activeServices = services.filter((s) => s.status === "active");
  const activeStaff = staff.filter((m) => m.status === "active");

  /**
   * Estado VIVO de la cita, leído del store.
   *
   * El prop `appointment` es la foto del momento en que se abrió el modal: al
   * cambiar el estado, el store y la base se actualizan pero ese objeto sigue
   * igual, así que leer de él dejaba la píldora clavada en el estado viejo y
   * parecía que el clic no hacía nada.
   */
  const liveAppointment = useAppointmentsStore((s) => currentAppointment(appointment, s.appointments, s.linkedAppointment));
  const liveStatus = liveAppointment?.status ?? null;
  const liveSaleId = liveAppointment?.sale_id ?? null;

  // Se resuelve contra el store y no contra el dato embebido en la cita para
  // que el teléfono siga al cliente que está elegido AHORA en el desplegable,
  // aunque el dueño lo acabe de cambiar sin guardar todavía.
  const selectedCustomer = customers.find((c) => c.id === form.customer_id) ?? null;
  const customerWhatsapp = toWhatsappNumber(selectedCustomer?.phone);

  const confirmationMessage = buildConfirmationMessage({
    customerName: selectedCustomer?.full_name ?? "",
    serviceName:
      services.find((s) => s.id === form.service_id)?.name || form.service_type || form.title,
    date: form.appointment_date,
    startTime: form.start_time,
    timeFormat,
  });

  // Aviso de cancelación al cliente: mismo texto que el de la notificación
  // "Cita cancelada por el cliente" (lo manda una persona, sin API).
  const cancellationMessage = buildCancelNoticeMessage({
    customerName: selectedCustomer?.full_name.trim().split(" ")[0] ?? null,
    service: services.find((s) => s.id === form.service_id)?.name || form.service_type || form.title,
    date: form.appointment_date,
    time: formatAppointmentTime(form.start_time, timeFormat),
    businessName: businessDisplayName(settingsBusinessName, profile?.businessName),
  });

  useEffect(() => {
    if (customers.length === 0) fetchCustomers();
    if (services.length === 0) fetchServices();
    if (staff.length === 0) fetchStaff();
  }, [customers.length, fetchCustomers, services.length, fetchServices, staff.length, fetchStaff]);

  // Una lista no vacía puede ser anterior a una reserva pública. Refrescar el
  // cliente elegido evita mostrar «sin teléfono» cuando todavía no está en caché.
  useEffect(() => {
    if (form.customer_id) void fetchCustomer(form.customer_id);
  }, [form.customer_id, fetchCustomer]);
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const canUsePos = !isWorker || Boolean(profile?.workerPermissions?.pos);

  // Encabezado: el cliente es la línea principal. Mientras la lista de clientes
  // carga se usa el nombre embebido en la cita (si sigue siendo el mismo cliente).
  const headerCustomerName =
    selectedCustomer?.full_name ??
    (form.customer_id && form.customer_id === appointment?.customer_id ? appointment?.customers?.full_name : undefined) ??
    null;
  const headerServiceName = services.find((service) => service.id === form.service_id)?.name || form.service_type;
  const generatedTitle = [
    services.find((service) => service.id === form.service_id)?.name || form.service_type,
    selectedCustomer?.full_name,
  ].filter(Boolean).join(" · ");
  // ---- Disponibilidad: una persona no puede tener dos citas a la misma hora ----
  const fetchDayBusy = useAppointmentsStore((s) => s.fetchDayBusy);
  const [dayBusy, setDayBusy] = useState<BusyAppointment[]>([]);
  const refreshBusy = useCallback(async () => { if (form.appointment_date) setDayBusy(await fetchDayBusy(form.appointment_date)); }, [fetchDayBusy, form.appointment_date]);
  useEffect(() => {
    if (!form.appointment_date) return;
    let stale = false;
    void fetchDayBusy(form.appointment_date).then((rows) => { if (!stale) setDayBusy(rows); });
    return () => { stale = true; };
  }, [fetchDayBusy, form.appointment_date]);

  const teamIds = useMemo(
    () => (lockedStaffId ? [lockedStaffId] : staff.filter((member) => member.status === "active").map((member) => member.id)),
    [staff, lockedStaffId],
  );
  const staffNameOf = (id: string | null) => staff.find((member) => member.id === id)?.full_name ?? "Esa persona";
  const staffConflicts = form.staff_id ? conflictsFor(dayBusy, form.staff_id, form.start_time, form.end_time, appointment?.id) : [];
  // Sin persona elegida se asigna sola a quien esté libre; si hay equipo y nadie lo está, no hay cupo.
  const autoStaff = !form.staff_id && teamIds.length > 0 ? pickStaff(dayBusy, teamIds, form.start_time, form.end_time, appointment?.id) : null;
  const nobodyFree = !form.staff_id && teamIds.length > 0 && autoStaff === null;

  const saveForm = async (source: NewAppointmentInput = form): Promise<boolean> => {
    const input = { ...source, title: customTitle ? source.title : generatedTitle || source.title };
    setError("");
    // Con otro horario (p. ej. "Mover a…") los choques se recalculan sobre ese.
    const sameSlot = source.appointment_date === form.appointment_date && source.start_time === form.start_time && source.end_time === form.end_time;
    const busyNow = sameSlot ? dayBusy : await fetchDayBusy(source.appointment_date);
    const conflictsNow = source.staff_id ? conflictsFor(busyNow, source.staff_id, source.start_time, source.end_time, appointment?.id) : [];
    const autoNow = !source.staff_id && teamIds.length > 0 ? pickStaff(busyNow, teamIds, source.start_time, source.end_time, appointment?.id) : null;
    if (conflictsNow.length > 0) {
      setError(`${staffNameOf(source.staff_id)} ya tiene una cita en ese horario. Elige otra hora u otra persona.`);
      return false;
    }
    if (!source.staff_id && teamIds.length > 0 && autoNow === null) {
      setError("No hay nadie disponible a esa hora. Elige otra hora.");
      return false;
    }
    if (autoNow) input.staff_id = autoNow;
    if (!input.title.trim()) {
      setError("Elige un servicio o personaliza el título de la cita.");
      return false;
    }
    if (!input.appointment_date || !input.start_time || !input.end_time || input.start_time >= input.end_time) {
      setError("Revisa la fecha y el horario: el fin debe ser posterior al inicio.");
      return false;
    }
    const ok = appointment
      ? await updateAppointment(appointment.id, input)
      : await addAppointment(input);
    if (!ok) setError(useAppointmentsStore.getState().error ?? "No se pudo guardar la cita.");
    if (ok) { setForm(input); setSavedForm(input); void refreshBusy(); }
    return ok;
  };

  /**
   * Cerrar (Escape, X, fondo, "Volver") con cambios sin guardar pregunta antes:
   * se perdía todo lo escrito por un toque fuera del panel.
   */
  const requestClose = async () => {
    if (busy) return;
    if (dirty) {
      const discard = await confirm({
        title: "¿Descartar los cambios?",
        description: "Tienes cambios sin guardar en esta cita. Si cierras ahora, se pierden.",
        confirmLabel: "Descartar",
        cancelLabel: "Seguir editando",
        tone: "danger",
      });
      if (!discard) return;
    }
    onClose();
  };

  /**
   * "Mover a…" guarda al instante con el horario nuevo. Parte del formulario
   * actual: si había otros cambios sin guardar, se guardan junto con el
   * movimiento en vez de perderse.
   */
  const moveTo = async ({ date, start, end }: { date: string; start: string; end: string }) => {
    if (busy) return;
    const next = { ...form, appointment_date: date, start_time: start, end_time: end };
    setSaving(true);
    try {
      if (await saveForm(next)) {
        toast.success(`Cita movida al ${formatDateOnly(date, { weekday: "long", day: "numeric", month: "long" })}, ${formatAppointmentTime(start, timeFormat)}.`);
      }
    } finally { setSaving(false); }
  };
  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSaving(true);
    try { if (await saveForm()) onClose(); }
    finally { setSaving(false); }
  };

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false);

  const handleStatusChange = async (status: string) => {
    if (!appointment || status === liveStatus) return;
    // Completar una cita con servicio y sin venta la cierra sin plata ni
    // comisión: se pregunta antes, porque casi siempre lo que se quería era cobrar.
    if (status === "completed" && liveAppointment?.service_id && !liveSaleId && !showCompleteConfirm) {
      setShowCompleteConfirm(true);
      return;
    }
    setShowCompleteConfirm(false);
    if (status === "cancelled") {
      const who = selectedCustomer?.full_name?.trim();
      const when = `${formatDateOnly(form.appointment_date, { weekday: "long", day: "numeric", month: "long" })} a las ${formatAppointmentTime(form.start_time, timeFormat)}`;
      const proceed = await confirm({
        title: "¿Cancelar esta cita?",
        description: `${who ? `La cita de ${who}` : "La cita"} del ${when} quedará cancelada y su horario se libera.`,
        confirmLabel: "Sí, cancelar",
        cancelLabel: "No, mantenerla",
        tone: "danger",
      });
      if (!proceed) return;
    }
    if (status === "no_show") {
      const who = selectedCustomer?.full_name?.trim();
      const proceed = await confirm({
        title: "¿Marcar que no vino?",
        description: `${who ? `${who} quedará` : "La cita quedará"} como «No vino» y su horario se libera. Si te equivocaste, puedes volverla a pendiente.`,
        confirmLabel: "Sí, no vino",
        cancelLabel: "No, dejarla así",
      });
      if (!proceed) return;
    }
    const ok = await updateStatus(appointment.id, status);
    if (ok) {
      const label = STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status;
      toast.success(`Cita marcada como ${label.toLowerCase()}.`);
    } else {
      toast.error(useAppointmentsStore.getState().error ?? "No se pudo cambiar el estado.");
    }
  };

  const canCharge = !!liveAppointment?.service_id && !liveSaleId && liveStatus !== "cancelled" && liveStatus !== "no_show" && canUsePos;
  // Se evalúa al abrir el modal (`openedAt`): "No vino" aparece cuando ya pasó la hora de la cita.
  const showNoShow = liveAppointment ? canMarkNoShow(liveAppointment, openedAt) : false;
  // Recordatorio: cita confirmada que todavía no empezó. Mismo dato que el aviso de cancelación.
  const showReminder = liveAppointment ? canRemind(liveAppointment, openedAt) : false;
  const reminderMessage = buildReminderMessage({
    customerName: selectedCustomer?.full_name,
    service: services.find((s) => s.id === form.service_id)?.name || form.service_type || form.title,
    date: form.appointment_date,
    time: formatAppointmentTime(form.start_time, timeFormat),
    businessName: businessDisplayName(settingsBusinessName, profile?.businessName),
  });
  const chargedService = services.find((s) => s.id === liveAppointment?.service_id) ?? null;
  const confirmPending = async () => {
    if (!appointment || busy) return;
    setSaving(true);
    try {
      if (!await saveForm()) return;
      if (await updateStatus(appointment.id, "confirmed")) toast.success("Reserva confirmada.");
      else setError(useAppointmentsStore.getState().error ?? "No se pudo confirmar la reserva.");
    } finally { setSaving(false); }
  };

  const confirmDeleteAction = async () => {
    if (!appointment) return;
    const ok = await deleteAppointment(appointment.id);
    if (ok) {
      setShowDeleteConfirm(false);
      onClose();
    }
  };

  const handleServiceChange = (id: string) => {
    const svc = activeServices.find((s) => s.id === id);
    setForm((f) => ({
      ...f,
      service_id: id || null,
      // Sincroniza el texto y autocompleta título/duración a partir del servicio.
      service_type: svc ? svc.name : "",
      title: customTitle ? f.title : svc?.name ?? "",
      end_time: svc ? addMinutes(f.start_time, svc.duration_minutes) : f.end_time,
    }));
  };

  return (
    <>
    <Modal
      open
      onClose={() => {
        if (!busy) void requestClose();
      }}
      // El título sigue siendo el nombre accesible del diálogo ("Editar cita" /
      // "Nueva cita"), pero se ve como antetítulo: la línea principal es el cliente.
      title={<span className="block text-xs font-semibold uppercase tracking-wider text-on-surface-variant">{isEditing ? "Editar cita" : "Nueva cita"}</span>}
      description={
        // La fecha no se repite acá: la tarjeta "Fecha y hora" del cuerpo es su dueña.
        <span className="mt-2 flex items-center gap-3">
          <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary-container text-sm font-bold text-on-primary-container">
            {headerCustomerName ? initialsOf(headerCustomerName) : <User size={20} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 truncate text-lg font-bold text-on-surface">
                {headerCustomerName ?? (customTitle && form.title ? form.title : "Sin cliente")}
              </span>
              {liveStatus && (
                <span className={`inline-block shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_OPTIONS.find((option) => option.value === liveStatus)?.color ?? ""}`}>
                  {STATUS_OPTIONS.find((option) => option.value === liveStatus)?.label}
                </span>
              )}
            </span>
            <span className="block truncate text-sm text-on-surface-variant">
              {[
                headerServiceName,
                form.staff_id
                  ? staff.find((member) => member.id === form.staff_id)?.full_name ??
                    (form.staff_id === appointment?.staff_id ? appointment?.staff?.full_name : null)
                  : autoStaff ? staff.find((member) => member.id === autoStaff)?.full_name : null,
              ].filter(Boolean).join(" · ") || "Organiza la próxima visita"}
            </span>
          </span>
        </span>
      }
      placement="sheet"
      bodyClassName="border-t border-outline-variant/10"
      footerClassName="border-t border-outline-variant/20 bg-surface-container-low p-4 sm:px-6"
      footer={
        <div className="space-y-3">
          {/*
            Siguiente paso de una reserva pendiente. "Confirmar reserva" corre
            `confirmPending`, que PRIMERO guarda el formulario (`saveForm`) y
            después cambia el estado: con cambios sin guardar, los guarda también.
          */}
          {isEditing && liveStatus === "pending" && (
            <p className="rounded-xl bg-warning/10 px-3 py-2 text-xs text-on-surface">
              {dirty
                ? "Tienes cambios sin guardar: al confirmar la reserva también se guardan."
                : "Esta reserva está pendiente. Confírmala y después podrás avisarle al cliente por WhatsApp."}
            </p>
          )}
          {isEditing && liveStatus === "confirmed" && !dirty && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold text-primary" role="status">Reserva confirmada</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {customerWhatsapp ? <a href={whatsappUrl(confirmationMessage, customerWhatsapp)} target="_blank" rel="noopener noreferrer"
                  className="font-semibold text-primary underline underline-offset-4">Avisar por WhatsApp</a>
                  : <span className="text-xs text-on-surface-variant">Sin teléfono para avisar.</span>}
                {showReminder ? (customerWhatsapp
                  ? <a href={whatsappUrl(reminderMessage, customerWhatsapp)} target="_blank" rel="noopener noreferrer"
                      className="font-semibold text-primary underline underline-offset-4">Recordar por WhatsApp</a>
                  : <span className="inline-flex items-center gap-1.5">
                      <button type="button" disabled aria-describedby="reminder-no-phone" className="font-semibold text-on-surface-variant opacity-50">Recordar por WhatsApp</button>
                      <span id="reminder-no-phone" className="text-xs text-on-surface-variant">Sin teléfono</span>
                    </span>) : null}
              </div>
            </div>
          )}
          {isEditing && liveStatus === "cancelled" && !dirty && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold text-error-dim" role="status">Cita cancelada</span>
              {customerWhatsapp ? <a href={whatsappUrl(cancellationMessage, customerWhatsapp)} target="_blank" rel="noopener noreferrer"
                className="font-semibold text-primary underline underline-offset-4">Avisar por WhatsApp</a>
                : <span className="text-xs text-on-surface-variant">Sin teléfono para avisar.</span>}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            {isEditing ? <details className="group relative">
              <summary className={`${SUMMARY_CLASS} px-1`}>Más acciones<SummaryChevron /></summary>
              {/* Agrupado: reprogramar, después estados, y al final lo destructivo en rojo. */}
              <div className="absolute bottom-full left-0 mb-3 flex w-56 flex-col rounded-xl border border-outline-variant/30 bg-surface-container-high p-2 shadow-xl">
                {liveStatus !== "cancelled" && liveStatus !== "completed" && liveStatus !== "no_show" && !liveSaleId ? (
                  <button type="button" disabled={busy} onClick={() => setMoveOpen(true)} className="text-left rounded-lg p-2 text-sm text-on-surface hover:bg-surface-container-highest">
                    Mover a…
                  </button>
                ) : null}
                {showNoShow ? (
                  <button type="button" disabled={busy} onClick={() => void handleStatusChange("no_show")} className="text-left rounded-lg p-2 text-sm text-on-surface hover:bg-surface-container-highest">
                    Marcar como no vino
                  </button>
                ) : null}
                {STATUS_OPTIONS.filter(option => option.value !== liveStatus && option.value !== "confirmed" && option.value !== "no_show" && option.value !== "cancelled").map(option =>
                  <button key={option.value} type="button" disabled={busy} onClick={() => void handleStatusChange(option.value)} className="text-left rounded-lg p-2 text-sm text-on-surface hover:bg-surface-container-highest">
                    {option.value === "completed" ? "Marcar completada" : "Volver a pendiente"}
                  </button>)}
                <div role="separator" className="my-1 border-t border-outline-variant/30" />
                {liveStatus !== "cancelled" ? (
                  <button type="button" disabled={busy} onClick={() => void handleStatusChange("cancelled")} className="text-left rounded-lg p-2 text-sm text-error-dim hover:bg-error-container/20">
                    Cancelar cita
                  </button>
                ) : null}
                <button type="button" disabled={busy} onClick={() => setShowDeleteConfirm(true)} className="text-left rounded-lg p-2 text-sm font-semibold text-error-dim hover:bg-error-container/20">Eliminar cita</button>
              </div>
            </details> : <button type="button" onClick={() => void requestClose()} className="min-h-10 text-sm font-semibold text-on-surface-variant hover:text-on-surface">Volver</button>}
            <div className="flex flex-wrap justify-end gap-2">
              {/*
                Al editar, "Guardar cambios" solo se habilita con cambios: sin
                ellos no hay nada que guardar y no compite con la acción principal.
              */}
              <button type="submit" form="appointment-edit-form" disabled={busy || (isEditing && !dirty)}
                title={isEditing && !dirty ? "No hay cambios por guardar" : undefined}
                className={`rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-50 ${!isEditing ? "bg-primary text-on-primary" : dirty && liveStatus !== "pending" ? "bg-primary text-on-primary" : "border border-outline-variant/40 bg-surface-container-lowest text-on-surface"}`}>
                {busy ? "Guardando…" : isEditing ? "Guardar cambios" : "Crear cita"}
              </button>
              {liveStatus === "pending" ? <button type="button" disabled={busy} onClick={() => void confirmPending()} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50">Confirmar reserva</button>
                : canCharge && <Link href={`/dashboard/pos?appointment=${liveAppointment?.id}`} aria-disabled={busy || dirty} onClick={(event) => { if (busy || dirty) event.preventDefault(); else onClose(); }} title={dirty ? "Guarda los cambios antes de cobrar" : undefined} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50">
                  {chargedService ? `Cobrar ${fmtMoney(chargedService.price)}` : "Cobrar"}
                </Link>}
            </div>
          </div>
        </div>
      }
    >
        {isEditing && liveSaleId && (
          <div className="px-4 sm:px-6 py-3 border-b border-success/20 bg-success/10 shrink-0 text-sm font-semibold text-success">
            Cita cobrada: la venta ya está registrada.
          </div>
        )}

        {/* Form */}
        <form ref={dialogRef} id="appointment-edit-form" onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 sm:space-y-5">
          <fieldset disabled={busy} className="space-y-4 sm:space-y-5">
          {error && (
            <div className="rounded-xl bg-error-container/20 border border-error-container/30 px-4 py-3 text-sm text-error-dim">
              {error}
            </div>
          )}

          {/* Cliente */}
          <FormSection
            icon={<User size={14} />}
            title="Cliente"
            action={
              <button type="button" onClick={() => setShowNewCustomer(true)} className={SECTION_ACTION_CLASS}>
                <UserPlus size={14} aria-hidden="true" />Crear cliente
              </button>
            }
          >
            <div className="space-y-3">
              <Select
                aria-label="Cliente"
                searchable
                searchPlaceholder="Buscar cliente…"
                value={form.customer_id || ""}
                onChange={(e) =>
                  setForm({
                    ...form,
                    customer_id: e.target.value || null,
                  })
                }
              >
                  <option value="">Sin cliente</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name}
                      {c.phone ? ` · ${c.phone}` : ""}
                    </option>
                  ))}
                </Select>

              {/*
                Contacto del cliente. Las citas que entran por el sitio web público
                llegan como "Pendiente" y hay que confirmarlas a mano, así que el
                teléfono tiene que estar acá: sin él, el dueño ve la reserva pero no
                tiene cómo responderle a quien la hizo. Es el dato de la ficha del
                cliente (no se edita desde la cita) y es el que usan los avisos por
                WhatsApp de abajo.
              */}
              {selectedCustomer ? (
                <div className="space-y-1.5">
                  <span className="block text-[13px] font-semibold text-on-surface">Teléfono del cliente</span>
                  <div className="flex items-center gap-2 rounded-xl border border-outline-variant/30 bg-surface-container-lowest px-4 py-2.5">
                    <Phone size={14} aria-hidden="true" className="shrink-0 text-on-surface-variant" />
                    {selectedCustomer.phone ? (
                      <a
                        href={`tel:${selectedCustomer.phone}`}
                        className="text-sm font-medium text-on-surface hover:text-primary-ink transition-colors"
                      >
                        {selectedCustomer.phone}
                      </a>
                    ) : (
                      <span className="text-sm text-on-surface-variant">
                        Este cliente no tiene teléfono cargado.
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-on-surface-variant">
                    {selectedCustomer.phone
                      ? "Se usa para avisarle por WhatsApp. Se cambia en la ficha del cliente."
                      : "Sin teléfono no podrás avisarle por WhatsApp. Agrégalo en la ficha del cliente."}
                  </p>
                </div>
              ) : null}

              {/* Vehículo (lavaautos) */}
              {isCarWash && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-semibold text-on-surface block">
                      Placa
                    </label>
                    <input
                      type="text"
                      value={form.vehicle_plate}
                      onChange={(e) =>
                        setForm({ ...form, vehicle_plate: e.target.value.toUpperCase() })
                      }
                      className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all font-mono uppercase placeholder:text-on-surface-variant/50"
                      placeholder="ABC123"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[13px] font-semibold text-on-surface block">
                      Vehículo
                    </label>
                    <input
                      type="text"
                      value={form.vehicle_model}
                      onChange={(e) =>
                        setForm({ ...form, vehicle_model: e.target.value })
                      }
                      className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/50"
                      placeholder="Ej. Mazda 3 gris"
                    />
                  </div>
                </div>
              )}
            </div>
          </FormSection>

          {/* Servicio + profesional */}
          <FormSection icon={<Scissors size={14} />} title="Servicio y profesional">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
              <Select
                label="Servicio"
                value={form.service_id || ""}
                onChange={(e) => handleServiceChange(e.target.value)}
              >
                  <option value="">Sin servicio</option>
                  {form.service_id && services.some((s) => s.id === form.service_id && s.status !== "active") && <option value={form.service_id} disabled>{services.find((s) => s.id === form.service_id)?.name} (archivado)</option>}
                  {activeServices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
                {activeServices.length === 0 && (
                  <p className="mt-1.5 text-xs text-on-surface-variant">
                    Aún no tienes servicios.{" "}
                    <Link href="/dashboard/inventory/product?type=servicio" onClick={onClose} className="font-semibold text-primary underline">
                      Crea tu primer servicio
                    </Link>{" "}
                    para elegirlo aquí, o personaliza el título de la cita.
                  </p>
                )}
              </div>
              {lockedStaffId ? (
                <Select label="Profesional" value={lockedStaffId} disabled onChange={() => {}}>
                  <option value={lockedStaffId}>{staff.find((m) => m.id === lockedStaffId)?.full_name ?? "Tú"}</option>
                </Select>
              ) : (
              <Select
                label="Profesional"
                value={form.staff_id || ""}
                onChange={(e) =>
                  setForm({ ...form, staff_id: e.target.value || null })
                }
              >
                  <option value="">Asignar automáticamente (quien esté libre)</option>
                  {activeStaff.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.full_name}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          </FormSection>

          {/* Fecha y hora: un solo campo que abre el selector (valores en 24 h). */}
          <FormSection icon={<CalendarDays size={14} />} title="Fecha y hora">
            <DateTimeField
              label={null}
              value={{ date: form.appointment_date, start: form.start_time, end: form.end_time }}
              format={timeFormat}
              onChange={({ date, start, end }) => setForm({ ...form, appointment_date: date, start_time: start, end_time: end })}
              availability={{ staffId: form.staff_id, staffName: staffNameOf(form.staff_id), pool: teamIds, excludeId: appointment?.id ?? null, loadBusy: fetchDayBusy }}
              hours={businessHours}
            />
            {staffConflicts.length > 0 ? (
              <p role="alert" className="mt-3 rounded-xl bg-error/10 px-3 py-2 text-sm font-semibold text-error">
                {staffNameOf(form.staff_id)} ya tiene una cita de {formatAppointmentTime(staffConflicts[0].start_time, timeFormat)} a {formatAppointmentTime(staffConflicts[0].end_time, timeFormat)}. Elige otra hora u otra persona.
              </p>
            ) : nobodyFree ? (
              <p role="alert" className="mt-3 rounded-xl bg-error/10 px-3 py-2 text-sm font-semibold text-error">No hay nadie disponible a esa hora. Elige otra hora.</p>
            ) : autoStaff ? (
              <p className="mt-3 rounded-xl bg-primary/5 px-3 py-2 text-xs text-on-surface-variant">Se asignará automáticamente a <strong className="text-on-surface">{staffNameOf(autoStaff)}</strong>, que está disponible a esa hora.</p>
            ) : null}
          </FormSection>

          <div className="space-y-1">
          <details className="group rounded-2xl border border-outline-variant/20 px-3">
            <summary className={SUMMARY_CLASS}>Notas y detalles opcionales<SummaryChevron /></summary>
            <div className="space-y-4 pb-3 pt-1">
          {/* Description */}
          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-on-surface block">
              Descripción
            </label>
            <textarea
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
              rows={2}
              className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/50 resize-none"
              placeholder="Detalles de la cita..."
            />
          </div>

          {/* Notes */}
          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-on-surface block">
              Notas internas
            </label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={2}
              className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/50 resize-none"
              placeholder="Notas internas..."
            />
          </div>

            </div>
          </details>
          <details className="group rounded-2xl border border-outline-variant/20 px-3">
            <summary className={SUMMARY_CLASS}>Personalizar título<SummaryChevron /></summary>
            <div className="pb-3 pt-1">
          {/* Title: sin asterisco, como el resto (si no lo tocas, se arma solo con servicio y cliente). */}
          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-on-surface block">
              Título
            </label>
            <input
              type="text"
              value={customTitle ? form.title : generatedTitle || form.title}
              onChange={(e) => { setCustomTitle(true); setForm({ ...form, title: e.target.value }); }}
              className="w-full bg-surface-container-lowest border border-outline-variant/30 rounded-xl py-2.5 px-4 text-sm text-on-surface focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all placeholder:text-on-surface-variant/50"
              placeholder="Ej. Corte de cabello"
            />
            <p className="text-xs text-on-surface-variant">Si no lo cambias, se arma con el servicio y el cliente.</p>
          </div>

            </div>
          </details>
          </div>
          </fieldset>
        </form>
    </Modal>

      {showDeleteConfirm && (
        <Modal
          open
          onClose={() => {
            if (!busy) setShowDeleteConfirm(false);
          }}
          title="Eliminar cita"
          description="¿Estás seguro de eliminar esta cita? Esta acción no se puede deshacer."
          role="alertdialog"
          size="sm"
          showCloseButton={false}
          className="text-center"
        >
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold text-on-surface-variant hover:bg-surface-container-highest transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmDeleteAction}
                disabled={busy}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold bg-error text-on-error hover:bg-error/90 transition-colors disabled:opacity-50"
              >
                {submitting ? "Eliminando…" : "Eliminar"}
              </button>
            </div>
        </Modal>
      )}

      {showCompleteConfirm && (
        <Modal
          open
          onClose={() => {
            if (!busy) setShowCompleteConfirm(false);
          }}
          title="¿Completar sin cobrar?"
          description="No se generará venta ni comisión. Si el cliente ya pagó, usa «Cobrar» en su lugar."
          role="alertdialog"
          size="sm"
          showCloseButton={false}
          className="text-center"
        >
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowCompleteConfirm(false)}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold text-on-surface-variant hover:bg-surface-container-highest transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleStatusChange("completed")}
                disabled={busy}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold bg-surface-container-high text-on-surface hover:bg-surface-container-highest transition-colors disabled:opacity-50"
              >
                Completar sin cobrar
              </button>
            </div>
        </Modal>
      )}

      {/*
        "Mover a…": el mismo selector de fecha y hora, controlado desde acá.
        Al pulsar «Listo» se guarda de una (ver `moveTo`).
      */}
      {moveOpen ? (
        <DateTimeDialog
          initial={{ date: form.appointment_date, start: form.start_time, end: form.end_time }}
          format={timeFormat}
          availability={{ staffId: form.staff_id, staffName: staffNameOf(form.staff_id), pool: teamIds, excludeId: appointment?.id ?? null, loadBusy: fetchDayBusy }}
          hours={businessHours}
          title="¿A dónde la mueves?"
          onClose={() => setMoveOpen(false)}
          onApply={(next) => { setMoveOpen(false); void moveTo(next); }}
        />
      ) : null}

      <QuickCustomerModal open={showNewCustomer} onClose={() => setShowNewCustomer(false)} onCreated={(id) => { setForm((f) => ({ ...f, customer_id: id })); setShowNewCustomer(false); }} />
    {confirmDialog}
    </>
  );
}
