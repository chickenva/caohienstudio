/**
 * CreateOrder.jsx
 * Admin tạo đơn đặt lịch hộ khách hàng từ trang quản lý.
 * Đồng bộ hoàn chỉnh với luồng đặt lịch khách hàng (Booking.jsx),
 * trang chi tiết đơn & hợp đồng (AdminOrderDetail.jsx) và Thời khóa biểu (StudioTimetable.jsx):
 *  - Gói dịch vụ chính + gói đi kèm (add-on) theo quy tắc lọc chuẩn
 *  - Lịch chụp theo buổi + khung giờ Thời khóa biểu + ngày lễ/nghỉ & Âm lịch + đối chiếu ca bận thực tế
 *  - Hình thức Studio / Ngoại cảnh + 20 mốc khu vực 7 bậc + tìm địa chỉ Photon + tính km & phụ thu OSRM tự động
 *  - Tài chính chuẩn hóa (addonAfter="đ", phụ thu di chuyển, tổng tiền, tiền cọc 30%, phương thức CASH/TRANSFER khi chốt lịch)
 *  - Chọn mẫu hợp đồng + ghi chú nội bộ + điều khoản hiển thị trên hợp đồng PDF
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Form,
  Input,
  Select,
  AutoComplete,
  Button,
  Card,
  message,
  Typography,
  Row,
  Col,
  Space,
  DatePicker,
  TimePicker,
  InputNumber,
  List,
  Tag,
  Alert,
  Tooltip,
  Checkbox,
  Switch,
  Modal,
  Descriptions,
  Spin,
} from "antd";
import {
  ArrowLeftOutlined,
  SaveOutlined,
  SearchOutlined,
  UserOutlined,
  PhoneOutlined,
  MailOutlined,
  InfoCircleOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  EnvironmentOutlined,
  CarOutlined,
  LoadingOutlined,
  CheckCircleOutlined,
  CopyOutlined,
  FileDoneOutlined,
  FilePdfOutlined,
  EyeOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import axios from "axios";
import dayjs from "dayjs";
import TimetableWidget, { useTimetableWidgetState } from "../../components/admin/TimetableWidget";
import {
  SHOOTING_LOCATION_TIERS,
  FORECAST_LOCATIONS,
  getBandForDistance,
  getReferenceTravelEstimate,
} from "../../utils/shootingLocations";
import { getLunarInfo } from "../../utils/lunarSolar";
import { getStatusConfig, formatBookingCode, formatBookingCodeWithHash } from "../../utils/bookingStatus";
import "./AdminOrderDetail.css";

const { Title, Text } = Typography;
const { TextArea } = Input;

const API_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV
    ? "http://localhost:5000/api"
    : "https://caohienstudio-api.onrender.com/api");

const SESSION_DEFAULT_HOURS = {
  MORNING: { start: "08:00", end: "12:00" },
  AFTERNOON: { start: "13:00", end: "17:00" },
  EVENING: { start: "17:30", end: "21:30" },
  FULL_DAY: { start: "08:00", end: "17:00" },
  CUSTOM: { start: "08:00", end: "12:00" },
};

const VALID_SESSIONS = new Set(Object.keys(SESSION_DEFAULT_HOURS));

const normalizeGeoText = (value = "") =>
  String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLocaleLowerCase("vi")
    .trim();

const getSuggestedTravelBufferMinutes = (distanceKm) => {
  const km = Number(distanceKm || 0);
  if (!Number.isFinite(km) || km <= 15) return 0;
  if (km <= 40) return 60;
  if (km <= 80) return 120;
  if (km <= 130) return 180;
  if (km <= 200) return 240;
  return 300;
};

const timeStringToMins = (str) => {
  if (!str || !str.includes(":")) return null;
  const [h, m] = str.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
};

const minutesToHHmm = (mins) =>
  `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

const getDaySessionStatuses = (dayBookings = [], isClosed = false) => {
  const active = dayBookings.filter((b) => b.status !== "CANCELED");
  const sessions = [
    { key: "MORNING", label: "Sáng", range: "08:00–12:00", start: 8 * 60, end: 12 * 60 },
    { key: "AFTERNOON", label: "Chiều", range: "13:00–17:00", start: 13 * 60, end: 17 * 60 },
    { key: "EVENING", label: "Tối", range: "17:30–21:30", start: 17 * 60 + 30, end: 21 * 60 + 30 },
  ];

  return sessions.map((session) => {
    if (isClosed) return { ...session, state: "closed", count: 0 };
    const blockers = active.filter((b) => {
      const s = timeStringToMins(b.start_time_str);
      const e = timeStringToMins(b.end_time_str);
      return s !== null && e !== null && s < session.end && e > session.start;
    });
    if (blockers.length === 0) return { ...session, state: "free", count: 0 };
    const maxEnd = Math.max(...blockers.map((b) => timeStringToMins(b.end_time_str) ?? session.end));
    const minStart = Math.min(...blockers.map((b) => timeStringToMins(b.start_time_str) ?? session.start));
    if (minStart <= session.start + 30 && maxEnd <= session.end - 90) {
      return { ...session, state: "partial", count: blockers.length, freeAfter: minutesToHHmm(maxEnd) };
    }
    return { ...session, state: "busy", count: blockers.length };
  });
};

const getToken = () => localStorage.getItem("token");

const OrdersCreate = () => {
  const [form] = Form.useForm();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [loading, setLoading] = useState(false);
  const [searchingCustomer, setSearchingCustomer] = useState(false);
  const [timetableModalOpen, setTimetableModalOpen] = useTimetableWidgetState();

  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  const [allServices, setAllServices] = useState([]);
  const [contractTypeOptions, setContractTypeOptions] = useState([]);
  const [holidays, setHolidays] = useState([]);

  const [selectedMainIds, setSelectedMainIds] = useState([]);
  const [selectedAddonIds, setSelectedAddonIds] = useState([]);

  // Địa điểm & phụ thu di chuyển 7 bậc OSRM
  const [locationOptions, setLocationOptions] = useState([]);
  const [locationSearching, setLocationSearching] = useState(false);
  const [locationCalculating, setLocationCalculating] = useState(false);
  const [selectedDestinationId, setSelectedDestinationId] = useState("");
  const [selectedCoordinates, setSelectedCoordinates] = useState(null);
  const [travelDistanceKm, setTravelDistanceKm] = useState(0);
  const [travelPricingSource, setTravelPricingSource] = useState("NOT_APPLICABLE");
  const [travelRequiresQuote, setTravelRequiresQuote] = useState(false);
  const searchTimeoutRef = useRef(null);
  const searchRequestIdRef = useRef(0);

  // Lịch bận thực tế của ngày đang chọn (đồng bộ Thời khóa biểu)
  const [dayTimetableBookings, setDayTimetableBookings] = useState([]);
  const [dayTimetableLoading, setDayTimetableLoading] = useState(false);

  // Modal hiển thị kết quả + QR hợp đồng khi tạo đơn ở trạng thái CONFIRMED
  const [confirmedResult, setConfirmedResult] = useState(null);

  // Xem trước hợp đồng PDF trực tiếp từ dữ liệu nháp
  const previewSectionRef = useRef(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [previewStale, setPreviewStale] = useState(false);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  // Form watchers
  const shootingType = Form.useWatch("shooting_type", form) || "STUDIO";
  const shootDate = Form.useWatch("shoot_date", form);
  const customStartTime = Form.useWatch("custom_start_time", form);
  const customEndTime = Form.useWatch("custom_end_time", form);
  const travelSurchargeAmount = Number(Form.useWatch("travel_surcharge_amount", form) || 0);
  const totalAmount = Number(Form.useWatch("total_amount", form) || 0);
  const depositAmount = Number(Form.useWatch("deposit_amount", form) || 0);
  const paidAmount = Number(Form.useWatch("paid_amount", form) || 0);
  const orderStatus = Form.useWatch("status", form) || "WAITING_PAYMENT";
  const orderNoteValue = Form.useWatch("note", form);

  const isStudio = shootingType === "STUDIO";

  // Đọc tham số ?date=YYYY-MM-DD&session=... từ Thời khóa biểu
  useEffect(() => {
    const dateParam = searchParams.get("date");
    const sessionParam = searchParams.get("session");
    const nextValues = {};
    if (dateParam && dayjs(dateParam, "YYYY-MM-DD", true).isValid()) {
      nextValues.shoot_date = dayjs(dateParam, "YYYY-MM-DD");
    }
    if (sessionParam && VALID_SESSIONS.has(sessionParam)) {
      const def = SESSION_DEFAULT_HOURS[sessionParam];
      nextValues.shooting_session = sessionParam;
      nextValues.custom_start_time = dayjs(def.start, "HH:mm");
      nextValues.custom_end_time = dayjs(def.end, "HH:mm");
    }
    if (Object.keys(nextValues).length > 0) {
      form.setFieldsValue(nextValues);
    }
  }, [searchParams, form]);

  // Dọn debounce tìm kiếm địa chỉ khi rời trang
  useEffect(() => () => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchRequestIdRef.current += 1;
  }, []);

  // Tải danh sách dịch vụ, mẫu hợp đồng và ngày lễ/nghỉ studio
  useEffect(() => {
    let active = true;
    const loadInitialOptions = async () => {
      try {
        const [serviceRes, templateRes, holidayRes] = await Promise.allSettled([
          axios.get(`${API_URL}/services`),
          axios.get(`${API_URL}/website/admin/contract-templates`, {
            headers: { Authorization: `Bearer ${getToken()}` },
          }),
          axios.get(`${API_URL}/holidays`, { params: { is_active: "true" } }),
        ]);

        if (!active) return;

        if (serviceRes.status === "fulfilled") {
          const services = Array.isArray(serviceRes.value.data)
            ? serviceRes.value.data
            : serviceRes.value.data?.services || [];
          setAllServices(services);
        } else {
          message.error("Không thể tải danh sách dịch vụ");
        }

        if (templateRes.status === "fulfilled") {
          const options = templateRes.value.data?.options || [];
          setContractTypeOptions(options);
          if (options.length === 1) {
            form.setFieldsValue({ contract_type: options[0].contract_type });
          }
        } else {
          message.error(
            templateRes.reason?.response?.data?.message || "Không thể tải danh sách mẫu hợp đồng"
          );
        }

        if (holidayRes.status === "fulfilled") {
          setHolidays(holidayRes.value.data?.holidays || []);
        }
      } catch {
        // Đã xử lý theo từng request
      }
    };

    loadInitialOptions();
    return () => {
      active = false;
    };
  }, [form]);

  // Tải lịch chụp thực tế của ngày đang chọn từ Thời khóa biểu Admin
  const shootDateStr = shootDate && dayjs.isDayjs(shootDate) ? shootDate.format("YYYY-MM-DD") : null;
  useEffect(() => {
    let active = true;
    if (!shootDateStr) {
      return undefined;
    }

    const fetchDayTimetable = async () => {
      setDayTimetableLoading(true);
      try {
        const res = await axios.get(`${API_URL}/bookings/admin/timetable`, {
          params: { startDate: shootDateStr, endDate: shootDateStr, shooting_type: "ALL" },
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        if (active) {
          setDayTimetableBookings(res.data?.bookings || []);
        }
      } catch {
        if (active) setDayTimetableBookings([]);
      } finally {
        if (active) setDayTimetableLoading(false);
      }
    };

    fetchDayTimetable();
    return () => {
      active = false;
    };
  }, [shootDateStr]);

  // Tra cứu ngày lễ / ngày nghỉ & Âm lịch cho 1 ngày bất kỳ
  const getSpecialDayInfo = useCallback(
    (cellDate) => {
      if (!cellDate || !dayjs.isDayjs(cellDate)) return null;
      const dateStr = cellDate.format("YYYY-MM-DD");
      const monthDayStr = cellDate.format("MM-DD");

      const holiday = holidays.find((h) => {
        if (h.is_recurring_yearly) {
          const hStart = (h.start_date || "").slice(5);
          const hEnd = (h.end_date || "").slice(5);
          return monthDayStr >= hStart && monthDayStr <= hEnd;
        }
        return dateStr >= h.start_date && dateStr <= h.end_date;
      });

      const lunar = getLunarInfo(cellDate);
      const isNational = holiday?.type === "NATIONAL";
      const isStudioHoliday = holiday?.type === "STUDIO";
      const isClosed = holiday?.is_closed === true;

      return {
        holiday,
        lunar,
        isNational,
        isStudioHoliday,
        isClosed,
        name: holiday?.name || lunar?.holidayName,
        surchargeNote: holiday?.surcharge_note,
      };
    },
    [holidays]
  );

  // === LỌC GÓI CHÍNH & ADDON (đồng bộ 100% Booking.jsx & AdminOrderDetail.jsx) ===
  const mainServicesList = useMemo(
    () =>
      allServices.filter((s) => {
        if (s.category === "PRINT") return false;
        if (s.allow_addon === true) return false;
        const nameLow = (s.name || "").toLocaleLowerCase("vi");
        if (nameLow.includes("gói lẻ lễ tối") || nameLow.includes("gói thêm flycam")) return false;
        return true;
      }),
    [allServices]
  );

  const getAddonServicesToDisplay = useCallback(
    (mainIds = selectedMainIds) => {
      const selectedIdSet = new Set((mainIds || []).map(String));
      const selectedMains = allServices.filter((s) => selectedIdSet.has(String(s._id)));
      const addons = allServices.filter(
        (s) => !selectedIdSet.has(String(s._id)) && (s.allow_addon === true || s.category === "PRINT")
      );

      selectedMains.forEach((selectedMain) => {
        const mainName = (selectedMain.name || "").toLocaleLowerCase("vi");
        if (mainName.includes("chụp truyền thống") || mainName.includes("combo")) {
          const goiLe = allServices.find((s) =>
            (s.name || "").toLocaleLowerCase("vi").includes("gói lẻ lễ tối")
          );
          if (goiLe && !addons.some((a) => String(a._id) === String(goiLe._id))) {
            addons.push(goiLe);
          }
        }
        if (mainName.includes("quay") || mainName.includes("combo")) {
          const flycam = allServices.find((s) =>
            (s.name || "").toLocaleLowerCase("vi").includes("gói thêm flycam")
          );
          if (flycam && !addons.some((a) => String(a._id) === String(flycam._id))) {
            addons.push(flycam);
          }
        }
      });

      const uniqueAddons = addons.filter(
        (item, index, self) =>
          index === self.findIndex((t) => String(t._id) === String(item._id))
      );
      uniqueAddons.sort((a, b) => {
        const aIsSpecial =
          (a.name || "").toLocaleLowerCase("vi").includes("gói lẻ lễ tối") ||
          (a.name || "").toLocaleLowerCase("vi").includes("gói thêm flycam");
        const bIsSpecial =
          (b.name || "").toLocaleLowerCase("vi").includes("gói lẻ lễ tối") ||
          (b.name || "").toLocaleLowerCase("vi").includes("gói thêm flycam");
        if (aIsSpecial && !bIsSpecial) return -1;
        if (!aIsSpecial && bIsSpecial) return 1;
        return 0;
      });

      return uniqueAddons;
    },
    [allServices, selectedMainIds]
  );

  const addonServicesList = useMemo(
    () => getAddonServicesToDisplay(selectedMainIds),
    [getAddonServicesToDisplay, selectedMainIds]
  );

  // === TÍNH GIÁ ĐỒNG BỘ (Gói chính + Addon + Phụ thu di chuyển -> Tổng tiền -> Cọc 30%) ===
  const calculateServicesSubtotal = useCallback(
    (mainIds, addonIds) => {
      const mainTotal = (mainIds || []).reduce((sum, id) => {
        const service = allServices.find((s) => String(s._id) === String(id));
        return sum + Number(service?.base_price || 0);
      }, 0);
      const addonTotal = (addonIds || []).reduce((sum, id) => {
        const addon = allServices.find((a) => String(a._id) === String(id));
        return sum + Number(addon?.base_price || 0);
      }, 0);
      return mainTotal + addonTotal;
    },
    [allServices]
  );

  const syncFinancialFields = useCallback(
    (mainIds, addonIds, surchargeValue) => {
      const servicesSubtotal = calculateServicesSubtotal(mainIds, addonIds);
      const safeSurcharge = Math.max(0, Number(surchargeValue || 0));
      const nextTotal = servicesSubtotal + safeSurcharge;
      const nextDeposit = Math.round(nextTotal * 0.3);
      const nextFields = {
        total_amount: nextTotal,
        deposit_amount: nextDeposit,
      };
      if (form.getFieldValue("status") === "CONFIRMED") {
        nextFields.paid_amount = nextDeposit;
      }
      form.setFieldsValue(nextFields);
    },
    [calculateServicesSubtotal, form]
  );

  const handleMainServiceChange = (serviceIds) => {
    setSelectedMainIds(serviceIds);
    const newAddonList = getAddonServicesToDisplay(serviceIds);
    const validAddonIds = selectedAddonIds.filter((id) =>
      newAddonList.some((a) => String(a._id) === String(id))
    );
    setSelectedAddonIds(validAddonIds);
    form.setFieldsValue({ serviceId: serviceIds, extra_service_ids: validAddonIds });

    const currentSurcharge =
      form.getFieldValue("shooting_type") === "OUTDOOR"
        ? Number(form.getFieldValue("travel_surcharge_amount") || 0)
        : 0;
    syncFinancialFields(serviceIds, validAddonIds, currentSurcharge);
  };

  const handleAddonsChange = (addonIds) => {
    setSelectedAddonIds(addonIds);
    form.setFieldsValue({ extra_service_ids: addonIds });

    const currentSurcharge =
      form.getFieldValue("shooting_type") === "OUTDOOR"
        ? Number(form.getFieldValue("travel_surcharge_amount") || 0)
        : 0;
    syncFinancialFields(selectedMainIds, addonIds, currentSurcharge);
  };

  const handleTravelSurchargeChange = (val) => {
    const amount = Math.max(0, Number(val || 0));
    setTravelRequiresQuote(false);
    form.setFieldsValue({ travel_surcharge_amount: amount });
    syncFinancialFields(selectedMainIds, selectedAddonIds, amount);
  };

  const handleTotalAmountChange = (val) => {
    const nextTotal = Math.max(0, Number(val || 0));
    const nextDeposit = Math.round(nextTotal * 0.3);
    const nextFields = { deposit_amount: nextDeposit };
    if (form.getFieldValue("status") === "CONFIRMED") {
      nextFields.paid_amount = nextDeposit;
    }
    form.setFieldsValue(nextFields);
  };

  // === HÌNH THỨC CHỤP, KHU VỰC 7 BẬC, PHOTON AUTOCOMPLETE & TÍNH KM OSRM ===
  const handleShootingTypeChange = (type) => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchRequestIdRef.current += 1;
    setLocationOptions([]);
    setLocationSearching(false);
    setSelectedCoordinates(null);
    setTravelRequiresQuote(false);

    if (type === "STUDIO") {
      setSelectedDestinationId("");
      setTravelDistanceKm(0);
      setTravelPricingSource("NOT_APPLICABLE");
      form.setFieldsValue({
        shooting_type: "STUDIO",
        travel_destination_id: undefined,
        location: "Cao Hiển Studio",
        travel_surcharge_amount: 0,
      });
      syncFinancialFields(selectedMainIds, selectedAddonIds, 0);
    } else {
      setTravelDistanceKm(null);
      setTravelPricingSource("");
      const currentLoc = form.getFieldValue("location");
      form.setFieldsValue({
        shooting_type: "OUTDOOR",
        location: currentLoc === "Cao Hiển Studio" ? "" : currentLoc,
        travel_surcharge_amount: 0,
      });
      syncFinancialFields(selectedMainIds, selectedAddonIds, 0);
    }
  };

  const handleDestinationRegionChange = (destId) => {
    setSelectedDestinationId(destId || "");
    setSelectedCoordinates(null);
    setLocationOptions([]);

    if (!destId) {
      setTravelDistanceKm(null);
      setTravelPricingSource("");
      setTravelRequiresQuote(false);
      form.setFieldsValue({ travel_surcharge_amount: 0 });
      syncFinancialFields(selectedMainIds, selectedAddonIds, 0);
      return;
    }

    const destination = FORECAST_LOCATIONS.find((item) => item.id === destId);
    if (!destination) return;

    const estimate = getReferenceTravelEstimate(destination);
    setTravelDistanceKm(estimate.distanceKm);
    setTravelPricingSource(estimate.source || "CITY_REFERENCE");
    setTravelRequiresQuote(Boolean(estimate.requiresQuote));

    const newSurcharge = estimate.requiresQuote ? 0 : Number(estimate.surchargeAmount || 0);
    form.setFieldsValue({ travel_surcharge_amount: newSurcharge });
    syncFinancialFields(selectedMainIds, selectedAddonIds, newSurcharge);
  };

  const handleAdminAddressSearch = (searchText) => {
    const trimmed = String(searchText || "").trim();
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
      searchTimeoutRef.current = null;
    }
    const requestId = ++searchRequestIdRef.current;

    if (trimmed.length < 2) {
      setLocationOptions([]);
      setLocationSearching(false);
      return;
    }

    setLocationSearching(true);
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const selectedRegion = FORECAST_LOCATIONS.find((item) => item.id === selectedDestinationId);
        const queryText = selectedRegion
          ? `${trimmed}, ${selectedRegion.regionName || selectedRegion.name}, Vietnam`
          : trimmed;
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(
          queryText
        )}&limit=15&lang=default&bbox=102.14,8.56,109.46,23.39`;
        const res = await axios.get(url);
        if (requestId !== searchRequestIdRef.current) return;

        const features = Array.isArray(res.data?.features) ? res.data.features : [];
        const suggestions = features
          .filter((f) => f.properties?.countrycode === "VN")
          .map((f, idx) => {
            const p = f.properties || {};
            const parts = [p.name, p.street, p.district, p.city || p.state, p.country].filter(Boolean);
            const uniqueParts = parts.filter(
              (part, i) =>
                parts.findIndex((cand) => normalizeGeoText(cand) === normalizeGeoText(part)) === i
            );
            const label = uniqueParts.join(", ");
            const coords = Array.isArray(f.geometry?.coordinates)
              ? { lon: Number(f.geometry.coordinates[0]), lat: Number(f.geometry.coordinates[1]) }
              : null;
            return label && coords
              ? {
                  value: label,
                  label,
                  key: `${label}-${idx}`,
                  coordinates: coords,
                }
              : null;
          })
          .filter(Boolean);
        setLocationOptions(suggestions);
      } catch (err) {
        if (requestId === searchRequestIdRef.current) {
          console.error("Lỗi tìm kiếm địa chỉ Photon:", err);
          setLocationOptions([]);
        }
      } finally {
        if (requestId === searchRequestIdRef.current) {
          setLocationSearching(false);
        }
      }
    }, 350);
  };

  const calculateAdminTravel = async (coords, customText) => {
    const locText = customText || form.getFieldValue("location");
    if (!coords && (!locText || !locText.trim())) {
      message.warning("Vui lòng nhập địa điểm chụp ngoại cảnh trước khi tính.");
      return;
    }

    setLocationCalculating(true);
    try {
      let targetCoords = coords;
      if (!targetCoords && locText) {
        const selectedRegion = FORECAST_LOCATIONS.find((item) => item.id === selectedDestinationId);
        const queryText = selectedRegion
          ? `${locText.trim()}, ${selectedRegion.regionName || selectedRegion.name}, Vietnam`
          : locText.trim();
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(
          queryText
        )}&limit=3&lang=default&bbox=102.14,8.56,109.46,23.39`;
        const photonRes = await axios.get(url);
        const first = photonRes.data?.features?.find((f) => f.geometry?.coordinates);
        if (first) {
          targetCoords = {
            lon: Number(first.geometry.coordinates[0]),
            lat: Number(first.geometry.coordinates[1]),
          };
        }
      }

      if (!targetCoords) {
        message.warning(
          "Không tìm thấy tọa độ đường bộ cho địa điểm này. Bạn có thể chọn Khu vực tham khảo hoặc tự điền phụ thu."
        );
        return;
      }

      setSelectedCoordinates(targetCoords);
      const res = await axios.post(`${API_URL}/bookings/travel-estimate`, {
        destination_id: selectedDestinationId || undefined,
        destination_coordinates: targetCoords,
        has_custom_location: true,
      });

      const estimate = res.data;
      if (estimate) {
        setTravelDistanceKm(estimate.distanceKm);
        setTravelPricingSource(estimate.source || "OSRM_ROUTE");
        setTravelRequiresQuote(Boolean(estimate.requiresQuote));

        const newAmount = estimate.requiresQuote ? 0 : Number(estimate.surchargeAmount || 0);
        form.setFieldsValue({ travel_surcharge_amount: newAmount });
        syncFinancialFields(selectedMainIds, selectedAddonIds, newAmount);

        if (estimate.requiresQuote) {
          message.warning(
            `Cự ly ${estimate.distanceKm != null ? `${estimate.distanceKm} km` : "xa"} — vượt 250 km hoặc cần báo giá riêng. Vui lòng tự nhập số tiền phụ thu thực tế.`
          );
        } else {
          message.success(
            `Đã tính cự ly: ${estimate.distanceKm} km · Phụ thu tự động: ${estimate.surchargeText}`
          );
        }
      }
    } catch (err) {
      console.error("Lỗi tính phụ thu OSRM:", err);
      message.error("Không thể kết nối dịch vụ tính tuyến. Bạn có thể tự điều chỉnh phụ thu thủ công.");
    } finally {
      setLocationCalculating(false);
    }
  };

  // Áp dụng nhanh gợi ý cộng giờ di chuyển cho đơn ngoại cảnh trên Thời khóa biểu
  const suggestedBufferMins = useMemo(
    () => (isStudio ? 0 : getSuggestedTravelBufferMinutes(travelDistanceKm)),
    [isStudio, travelDistanceKm]
  );

  const handleApplyTravelBuffer = () => {
    if (!suggestedBufferMins) return;
    const baseEnd = customEndTime && dayjs.isDayjs(customEndTime) ? customEndTime : dayjs("12:00", "HH:mm");
    const nextEnd = baseEnd.add(suggestedBufferMins, "minute");
    const cappedEnd = nextEnd.hour() < baseEnd.hour() ? dayjs("23:30", "HH:mm") : nextEnd;
    const hoursText = (suggestedBufferMins / 60).toFixed(suggestedBufferMins % 60 === 0 ? 0 : 1);
    const currentNote = form.getFieldValue("schedule_note") || "";
    const autoNote = `Ngoại cảnh ~${travelDistanceKm} km (+${hoursText}h di chuyển)`;
    form.setFieldsValue({
      custom_end_time: cappedEnd,
      schedule_note: currentNote ? currentNote : autoNote,
      use_custom_time_on_contract: false,
    });
    message.success(`Đã cộng +${hoursText}h di chuyển vào giờ kết thúc dự kiến trên Thời khóa biểu!`);
  };

  // === TÌM KIẾM & CHỌN KHÁCH HÀNG ===
  const handleSearchCustomer = async () => {
    const keyword = form.getFieldValue("customer_search");
    if (!keyword || keyword.trim().length < 2) {
      message.warning("Vui lòng nhập email, số điện thoại hoặc tên khách hàng");
      return;
    }

    setSearchingCustomer(true);
    try {
      const res = await axios.get(
        `${API_URL}/users/admin/customers/search?keyword=${encodeURIComponent(keyword.trim())}`,
        { headers: { Authorization: `Bearer ${getToken()}` } }
      );
      setCustomerResults(res.data || []);
      if ((res.data || []).length === 0) {
        message.info("Không tìm thấy khách hàng có sẵn, bạn có thể nhập trực tiếp thông tin mới.");
      }
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể tìm khách hàng");
    } finally {
      setSearchingCustomer(false);
    }
  };

  const handleSelectCustomer = (customer) => {
    setSelectedCustomer(customer);
    form.setFieldsValue({
      customer_id: customer._id,
      customer_full_name: customer.full_name,
      customer_email: customer.email?.endsWith("@caohienstudio.local") ? "" : customer.email,
      customer_phone: customer.phone,
    });
    message.success("Đã chọn khách hàng có sẵn");
  };

  const handleClearCustomer = () => {
    setSelectedCustomer(null);
    form.setFieldsValue({
      customer_id: undefined,
      customer_full_name: "",
      customer_email: "",
      customer_phone: "",
    });
  };

  // === XEM TRƯỚC HỢP ĐỒNG PDF TRỰC TIẾP (KHÔNG LƯU DB) ===
  const handlePreviewDraftPdf = async () => {
    let values;
    try {
      values = await form.validateFields([
        "customer_full_name",
        "customer_phone",
        "customer_email",
        "serviceId",
        "shoot_date",
        "shooting_type",
        "shooting_session",
        "location",
        "total_amount",
        "deposit_amount",
        "contract_type",
      ]);
    } catch {
      message.warning("Vui lòng điền đủ thông tin khách hàng, gói dịch vụ, lịch chụp, địa điểm và mẫu hợp đồng trước khi xem trước.");
      return;
    }

    const allValues = form.getFieldsValue(true);
    const startStr =
      allValues.custom_start_time && dayjs.isDayjs(allValues.custom_start_time)
        ? allValues.custom_start_time.format("HH:mm")
        : undefined;
    const endStr =
      allValues.custom_end_time && dayjs.isDayjs(allValues.custom_end_time)
        ? allValues.custom_end_time.format("HH:mm")
        : undefined;

    if (startStr && endStr && timeStringToMins(endStr) <= timeStringToMins(startStr)) {
      message.error("Giờ kết thúc dự kiến phải lớn hơn giờ bắt đầu.");
      return;
    }

    setPreviewing(true);
    try {
      const surchargeVal = isStudio ? 0 : Math.max(0, Number(allValues.travel_surcharge_amount || 0));
      const surchargeStatus = isStudio || surchargeVal === 0 ? "NOT_APPLICABLE" : "ESTIMATED";

      const payload = {
        customer_full_name: values.customer_full_name?.trim(),
        customer_phone: values.customer_phone?.trim(),
        customer_email: values.customer_email?.trim() || "",
        service_id: selectedMainIds[0],
        service_ids: selectedMainIds,
        original_service_ids: selectedMainIds,
        extra_service_ids: selectedAddonIds,
        shoot_date: values.shoot_date ? values.shoot_date.format("YYYY-MM-DD") : undefined,
        shooting_type: values.shooting_type || "STUDIO",
        shooting_session: values.shooting_session,
        custom_start_time: startStr,
        custom_end_time: endStr,
        use_custom_time_on_contract: Boolean(allValues.use_custom_time_on_contract),
        location: isStudio ? "Cao Hiển Studio" : values.location?.trim(),
        travel_surcharge_amount: surchargeVal,
        travel_surcharge_status: surchargeStatus,
        total_amount: Number(values.total_amount || 0),
        deposit_amount: Number(values.deposit_amount || 0),
        contract_note: allValues.contract_note?.trim() || "",
        contract_type: values.contract_type,
      };

      const res = await axios.post(
        `${API_URL}/bookings/admin/preview-draft-contract-pdf`,
        payload,
        {
          headers: { Authorization: `Bearer ${getToken()}` },
          responseType: "blob",
        }
      );

      const pdfBlob = new Blob([res.data], { type: "application/pdf" });
      const nextUrl = URL.createObjectURL(pdfBlob);
      setPreviewUrl((prev) => {
        if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setPreviewStale(false);
      message.success("Đã tạo bản xem trước hợp đồng!");
      if (previewSectionRef.current) {
        previewSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch (err) {
      let errMsg = "Không thể tạo bản xem trước hợp đồng.";
      if (err.response?.data instanceof Blob) {
        try {
          const txt = await err.response.data.text();
          const parsed = JSON.parse(txt);
          if (parsed.message) errMsg = parsed.message;
        } catch {
          // fallback
        }
      } else if (err.response?.data?.message) {
        errMsg = err.response.data.message;
      }
      message.error(errMsg);
    } finally {
      setPreviewing(false);
    }
  };

  // === SUBMIT ===
  const handleSubmit = async (values, redirectAfter = "detail") => {
    if (selectedMainIds.length === 0) {
      message.warning("Vui lòng chọn ít nhất 1 gói dịch vụ chính");
      return;
    }

    const startStr =
      values.custom_start_time && dayjs.isDayjs(values.custom_start_time)
        ? values.custom_start_time.format("HH:mm")
        : undefined;
    const endStr =
      values.custom_end_time && dayjs.isDayjs(values.custom_end_time)
        ? values.custom_end_time.format("HH:mm")
        : undefined;

    if (startStr && endStr && timeStringToMins(endStr) <= timeStringToMins(startStr)) {
      message.error("Giờ kết thúc dự kiến phải lớn hơn giờ bắt đầu.");
      return;
    }

    setLoading(true);
    try {
      const shootDateFormatted = values.shoot_date
        ? values.shoot_date.format("YYYY-MM-DD")
        : undefined;

      const surchargeVal = isStudio ? 0 : Math.max(0, Number(values.travel_surcharge_amount || 0));
      const surchargeStatus = isStudio || surchargeVal === 0 ? "NOT_APPLICABLE" : "ESTIMATED";
      const isConfirmed = values.status === "CONFIRMED";

      const payload = {
        customer_id: values.customer_id || undefined,
        customer_full_name: values.customer_full_name?.trim(),
        customer_email: values.customer_email?.trim() || undefined,
        customer_phone: values.customer_phone?.trim(),

        service_id: selectedMainIds[0],
        service_ids: selectedMainIds,
        original_service_ids: selectedMainIds,
        extra_service_ids: selectedAddonIds,

        shoot_date: shootDateFormatted,
        shooting_type: values.shooting_type || "STUDIO",
        shooting_session: values.shooting_session,
        custom_start_time: startStr,
        custom_end_time: endStr,
        schedule_note: values.schedule_note?.trim() || "",
        use_custom_time_on_contract: Boolean(values.use_custom_time_on_contract),

        location: isStudio ? "Cao Hiển Studio" : values.location?.trim(),
        travel_destination_id: isStudio ? "" : selectedDestinationId,
        travel_destination_coordinates: isStudio ? null : selectedCoordinates,
        travel_distance_km: isStudio ? 0 : travelDistanceKm,
        travel_surcharge_amount: surchargeVal,
        travel_surcharge_status: surchargeStatus,
        travel_pricing_source: isStudio
          ? "NOT_APPLICABLE"
          : travelPricingSource || (surchargeVal > 0 ? "MANUAL_ADMIN" : ""),

        note: values.note?.trim() || "",
        contract_note: values.contract_note?.trim() || "",
        contract_type: values.contract_type,

        total_amount: Number(values.total_amount || 0),
        deposit_amount: Number(values.deposit_amount || 0),
        status: values.status === "CONFIRMED" ? "CONFIRMED" : "WAITING_PAYMENT",
        ...(isConfirmed
          ? {
              paid_amount: Number(values.paid_amount || values.deposit_amount || 0),
              payment_method: values.payment_method || "CASH",
              payment_note: values.payment_note?.trim() || "",
            }
          : {}),
      };

      const res = await axios.post(`${API_URL}/bookings/admin/create`, payload, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });

      const createdId = res.data?.booking?._id;
      const emailNotification = res.data?.email_notification || null;

      if (redirectAfter !== "timetable" && res.data?.contract_link) {
        setConfirmedResult({
          bookingId: createdId,
          orderCode: formatBookingCode(res.data?.booking || res.data?.booking_code || createdId),
          status: payload.status,
          contractLink: res.data.contract_link,
          qrCode: res.data.qr_code,
          pdfUrl: res.data.pdf_url,
          depositAmount: payload.deposit_amount,
          paidAmount: res.data?.payment?.amount ?? payload.paid_amount,
          paymentMethod: res.data?.payment?.payment_method ?? payload.payment_method,
          emailNotification,
        });
        message.success(
          isConfirmed
            ? emailNotification?.sent
              ? `Tạo đơn, chốt lịch & đã gửi email xác nhận đến ${emailNotification.recipient}!`
              : "Tạo đơn & chốt lịch thành công!"
            : emailNotification?.sent
              ? `Tạo đơn & đã gửi email hợp đồng đến ${emailNotification.recipient}!`
              : "Tạo đơn & sinh hợp đồng thành công!"
        );
        return;
      }

      message.success(
        isConfirmed
          ? "Tạo đơn & chốt lịch thành công! Đã thêm vào Thời khóa biểu."
          : "Tạo đơn & gửi hợp đồng thành công! Đã thêm vào Thời khóa biểu."
      );

      if (redirectAfter === "timetable") {
        navigate("/admin/timetable");
      } else if (createdId) {
        navigate(`/admin/orders/${createdId}`);
      } else {
        navigate("/admin/orders");
      }
    } catch (err) {
      if (err.response?.data?.code === "HAS_PENDING_BOOKING") {
        const pendingCode = formatBookingCodeWithHash(err.response.data.booking_code || err.response.data.booking_id);
        message.error(
          `Khách hàng đang có đơn chưa hoàn thành (mã: ${pendingCode}). Vui lòng xử lý đơn đó trước.`
        );
      } else if (err.response?.status === 409) {
        message.error(err.response?.data?.message || "Studio/Ekip đã có lịch trong buổi này");
      } else {
        message.error(err.response?.data?.message || "Tạo đơn đặt hộ thất bại");
      }
    } finally {
      setLoading(false);
    }
  };

  // Dữ liệu hiển thị tóm tắt & lịch trong ngày
  const selectedMainServices = useMemo(
    () => allServices.filter((s) => selectedMainIds.includes(s._id)),
    [allServices, selectedMainIds]
  );
  const selectedAddonServices = useMemo(
    () => allServices.filter((s) => selectedAddonIds.includes(s._id)),
    [allServices, selectedAddonIds]
  );
  const servicesSubtotal = useMemo(
    () => calculateServicesSubtotal(selectedMainIds, selectedAddonIds),
    [calculateServicesSubtotal, selectedMainIds, selectedAddonIds]
  );

  const selectedDaySpecial = useMemo(
    () => (shootDate ? getSpecialDayInfo(shootDate) : null),
    [shootDate, getSpecialDayInfo]
  );
  const visibleDayBookings = useMemo(
    () => (shootDateStr ? dayTimetableBookings.filter((b) => b.status !== "CANCELED") : []),
    [shootDateStr, dayTimetableBookings]
  );
  const daySessionStatuses = useMemo(
    () => getDaySessionStatuses(visibleDayBookings, Boolean(selectedDaySpecial?.isClosed)),
    [visibleDayBookings, selectedDaySpecial]
  );

  // Kiểm tra trùng khung giờ với đơn đã có trong ngày đang chọn
  const overlappingBookings = useMemo(() => {
    if (!shootDateStr || visibleDayBookings.length === 0) return [];
    const sMin =
      customStartTime && dayjs.isDayjs(customStartTime)
        ? customStartTime.hour() * 60 + customStartTime.minute()
        : null;
    const eMin =
      customEndTime && dayjs.isDayjs(customEndTime)
        ? customEndTime.hour() * 60 + customEndTime.minute()
        : null;
    if (sMin === null || eMin === null || eMin <= sMin) return [];
    return visibleDayBookings.filter((b) => {
      const bs = timeStringToMins(b.start_time_str);
      const be = timeStringToMins(b.end_time_str);
      return bs !== null && be !== null && sMin < be && eMin > bs;
    });
  }, [shootDateStr, visibleDayBookings, customStartTime, customEndTime]);

  const moneyFormatter = (v) =>
    v != null && v !== "" ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "";
  const moneyParser = (v) => (v ? v.replace(/\D/g, "") : "");

  return (
    <div className="admin-order-detail-page">
      {/* Header điều hướng */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
          marginBottom: 20,
        }}
      >
        <Space align="center" size={12}>
          <Tooltip title="Quay lại danh sách đơn">
            <Button
              icon={<ArrowLeftOutlined />}
              onClick={() => navigate("/admin/orders")}
              size="large"
              className="back-btn"
            />
          </Tooltip>
          <div>
            <Title level={3} style={{ margin: 0 }}>
              Tạo đơn đặt lịch hộ khách
            </Title>
            <Text type="secondary" style={{ fontSize: 13 }}>
              Đồng bộ dịch vụ, lịch chụp Thời khóa biểu, phụ thu đường bộ OSRM và mẫu hợp đồng
            </Text>
          </div>
        </Space>

        <Button
          icon={<CalendarOutlined />}
          onClick={() => setTimetableModalOpen(true)}
          style={{ borderColor: "#BFA16A", color: "#8B7045", fontWeight: 600 }}
        >
          Tra cứu Thời khóa biểu
        </Button>
      </div>

      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => handleSubmit(values, "detail")}
        onValuesChange={() => {
          if (previewUrl) setPreviewStale(true);
        }}
        initialValues={{
          shooting_type: "STUDIO",
          location: "Cao Hiển Studio",
          travel_surcharge_amount: 0,
          total_amount: 0,
          deposit_amount: 0,
          paid_amount: 0,
          payment_method: "CASH",
          status: "WAITING_PAYMENT",
          use_custom_time_on_contract: false,
        }}
      >
        {/* === Card 1: THÔNG TIN KHÁCH HÀNG === */}
        <Card
          title={
            <span>
              1. Thông tin khách hàng{" "}
              <Tooltip title="Tìm khách đã có tài khoản hoặc nhập thông tin mới; hệ thống sẽ tự tạo tài khoản CUSTOMER nếu khách chưa đăng ký.">
                <InfoCircleOutlined
                  style={{ color: "#BFA16A", fontSize: 14, marginLeft: 4, cursor: "pointer" }}
                />
              </Tooltip>
            </span>
          }
          style={{
            marginBottom: 20,
            borderRadius: 12,
            border: "1px solid #efebe4",
            boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
          }}
        >
          <Form.Item label="Tìm kiếm khách hàng có sẵn" name="customer_search">
            <Input.Search
              placeholder="Nhập email, SĐT hoặc họ tên..."
              size="large"
              enterButton={
                <Button
                  type="primary"
                  icon={<SearchOutlined />}
                  loading={searchingCustomer}
                  style={{ backgroundColor: "#BFA16A", borderColor: "#BFA16A" }}
                >
                  Tìm
                </Button>
              }
              onSearch={handleSearchCustomer}
            />
          </Form.Item>

          {customerResults.length > 0 && (
            <List
              size="small"
              bordered
              style={{ marginBottom: 16, maxHeight: 220, overflowY: "auto" }}
              dataSource={customerResults}
              renderItem={(item) => (
                <List.Item
                  key={item._id}
                  actions={[
                    <Button
                      key="select"
                      type="link"
                      size="small"
                      onClick={() => handleSelectCustomer(item)}
                    >
                      Chọn
                    </Button>,
                  ]}
                >
                  <List.Item.Meta
                    avatar={<UserOutlined style={{ color: "#BFA16A" }} />}
                    title={
                      <Space size={6}>
                        <span>{item.full_name}</span>
                        {selectedCustomer?._id === item._id && <Tag color="green">Đã chọn</Tag>}
                      </Space>
                    }
                    description={`${item.email || ""}${item.phone ? ` • ${item.phone}` : ""}`}
                  />
                </List.Item>
              )}
            />
          )}

          {selectedCustomer && (
            <Alert
              type="success"
              showIcon
              style={{ marginBottom: 16 }}
              message="Đang dùng tài khoản khách hàng có sẵn"
              description={
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <strong>{selectedCustomer.full_name}</strong>
                    {selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ""}
                    {selectedCustomer.email ? ` · ${selectedCustomer.email}` : ""}
                  </div>
                  <Button size="small" onClick={handleClearCustomer}>
                    Bỏ chọn khách này
                  </Button>
                </div>
              }
            />
          )}

          <Form.Item name="customer_id" hidden>
            <Input />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item
                label="Họ và tên khách hàng"
                name="customer_full_name"
                rules={[{ required: true, message: "Vui lòng nhập họ tên khách hàng" }]}
              >
                <Input
                  size="large"
                  prefix={<UserOutlined style={{ color: "#BFA16A" }} />}
                  placeholder="Nguyễn Văn A"
                />
              </Form.Item>
            </Col>

            <Col xs={24} md={8}>
              <Form.Item
                label="Số điện thoại"
                name="customer_phone"
                rules={[
                  { required: true, message: "Vui lòng nhập số điện thoại để lập hợp đồng" },
                  { pattern: /^[0-9+() -]{8,15}$/, message: "Số điện thoại không hợp lệ" },
                ]}
              >
                <Input
                  size="large"
                  prefix={<PhoneOutlined style={{ color: "#BFA16A" }} />}
                  placeholder="0909 123 456"
                />
              </Form.Item>
            </Col>

            <Col xs={24} md={8}>
              <Form.Item
                label={
                  <span>
                    Email nhận hợp đồng{" "}
                    <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                      (tùy chọn)
                    </Text>
                  </span>
                }
                name="customer_email"
                rules={[{ type: "email", message: "Email không đúng định dạng" }]}
              >
                <Input
                  size="large"
                  prefix={<MailOutlined style={{ color: "#BFA16A" }} />}
                  placeholder="khachhang@gmail.com"
                />
              </Form.Item>
            </Col>
          </Row>
        </Card>

        {/* === Card 2: DỊCH VỤ & GÓI CHỤP === */}
        <Card
              title="2. Dịch vụ & Gói chụp"
              style={{
                marginBottom: 20,
                borderRadius: 12,
                border: "1px solid #efebe4",
                boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
              }}
            >
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item
                    label={<strong>Gói dịch vụ chính</strong>}
                    name="serviceId"
                    rules={[{ required: true, message: "Vui lòng chọn ít nhất 1 gói dịch vụ chính" }]}
                  >
                    <Select
                      mode="multiple"
                      showSearch
                      optionFilterProp="label"
                      maxTagCount={1}
                      maxTagPlaceholder={(omittedValues) => `+${omittedValues.length}`}
                      optionLabelProp="label"
                      placeholder="Chọn gói dịch vụ chính..."
                      size="large"
                      value={selectedMainIds}
                      onChange={handleMainServiceChange}
                      style={{ width: "100%" }}
                    >
                      {mainServicesList.map((service) => (
                        <Select.Option key={service._id} value={service._id} label={service.name}>
                          <Checkbox
                            checked={selectedMainIds.includes(service._id)}
                            style={{ marginRight: 8 }}
                          />
                          {service.name} — {Number(service.base_price || 0).toLocaleString("vi-VN")}đ
                        </Select.Option>
                      ))}
                    </Select>
                  </Form.Item>
                </Col>

                <Col xs={24} md={12}>
                  <Form.Item
                    label={<strong>Gói đi kèm (Add-on / In ấn)</strong>}
                    name="extra_service_ids"
                  >
                    <Select
                      mode="multiple"
                      showSearch
                      optionFilterProp="label"
                      maxTagCount={1}
                      maxTagPlaceholder={(omittedValues) => `+${omittedValues.length}`}
                      optionLabelProp="label"
                      placeholder={
                        selectedMainIds.length === 0
                          ? "Chọn gói chính trước để mở khóa add-on..."
                          : "Chọn các gói đi kèm..."
                      }
                      size="large"
                      value={selectedAddonIds}
                      onChange={handleAddonsChange}
                      disabled={selectedMainIds.length === 0}
                      style={{ width: "100%" }}
                    >
                      {addonServicesList.map((service) => (
                        <Select.Option key={service._id} value={service._id} label={service.name}>
                          <Checkbox
                            checked={selectedAddonIds.includes(service._id)}
                            style={{ marginRight: 8 }}
                          />
                          {service.name} (+{Number(service.base_price || 0).toLocaleString("vi-VN")}đ)
                        </Select.Option>
                      ))}
                    </Select>
                  </Form.Item>
                </Col>
              </Row>

              {/* Tóm tắt chi phí đồng bộ (bao gồm cả Phụ thu di chuyển) */}
              <div
                style={{
                  background: "#FAF7F2",
                  border: "1px solid #E8DED2",
                  borderRadius: 10,
                  padding: "16px 20px",
                  marginTop: 4,
                }}
              >
                <div
                  style={{
                    fontSize: 11,
                    color: "#888",
                    fontWeight: 700,
                    marginBottom: 12,
                    textTransform: "uppercase",
                    letterSpacing: "1.5px",
                  }}
                >
                  Tóm tắt chi phí đơn hàng
                </div>
                <Row gutter={[20, 14]} align="top">
                  <Col xs={24} md={9}>
                    <span
                      style={{
                        color: "#888",
                        fontSize: 11,
                        letterSpacing: 1.2,
                        textTransform: "uppercase",
                        fontWeight: 600,
                        display: "block",
                        marginBottom: 6,
                      }}
                    >
                      Gói chính
                    </span>
                    {selectedMainServices.length > 0 ? (
                      selectedMainServices.map((s) => (
                        <div
                          key={s._id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 8,
                            fontSize: 13,
                            color: "#2F2F2F",
                            marginBottom: 4,
                          }}
                        >
                          <span>• {s.name}</span>
                          <span style={{ fontWeight: 600, color: "#555", whiteSpace: "nowrap" }}>
                            {Number(s.base_price || 0).toLocaleString("vi-VN")}đ
                          </span>
                        </div>
                      ))
                    ) : (
                      <div style={{ fontSize: 13, color: "#aaa", fontStyle: "italic" }}>
                        Chưa chọn gói chính
                      </div>
                    )}
                  </Col>

                  <Col xs={24} md={9} style={{ borderLeft: "1px solid #E8DED2" }}>
                    <span
                      style={{
                        color: "#888",
                        fontSize: 11,
                        letterSpacing: 1.2,
                        textTransform: "uppercase",
                        fontWeight: 600,
                        display: "block",
                        marginBottom: 6,
                      }}
                    >
                      Add-on & Phụ thu
                    </span>
                    {selectedAddonServices.map((s) => (
                      <div
                        key={s._id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 13,
                          color: "#2F2F2F",
                          marginBottom: 4,
                        }}
                      >
                        <span>+ {s.name}</span>
                        <span style={{ fontWeight: 500, color: "#666", whiteSpace: "nowrap" }}>
                          +{Number(s.base_price || 0).toLocaleString("vi-VN")}đ
                        </span>
                      </div>
                    ))}
                    {!isStudio && (
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 13,
                          color: travelRequiresQuote ? "#d46b08" : "#2F2F2F",
                          marginBottom: 4,
                        }}
                      >
                        <span>
                          🚗 Phụ thu di chuyển
                          {travelDistanceKm != null ? ` (${travelDistanceKm} km)` : ""}
                        </span>
                        <span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                          {travelRequiresQuote && travelSurchargeAmount === 0
                            ? "Báo phí riêng"
                            : travelSurchargeAmount > 0
                            ? `+${travelSurchargeAmount.toLocaleString("vi-VN")}đ`
                            : "Miễn phí"}
                        </span>
                      </div>
                    )}
                    {selectedAddonServices.length === 0 && isStudio && (
                      <div style={{ fontSize: 13, color: "#aaa", fontStyle: "italic" }}>
                        Không có gói đi kèm
                      </div>
                    )}
                  </Col>

                  <Col xs={24} md={6} style={{ borderLeft: "1px solid #E8DED2", textAlign: "right" }}>
                    <span
                      style={{
                        color: "#888",
                        fontSize: 11,
                        letterSpacing: 1.2,
                        textTransform: "uppercase",
                        fontWeight: 600,
                        display: "block",
                        marginBottom: 4,
                      }}
                    >
                      Tổng cộng
                    </span>
                    <div style={{ fontSize: 20, fontWeight: 700, color: "#BFA16A" }}>
                      {(totalAmount || servicesSubtotal + (isStudio ? 0 : travelSurchargeAmount)).toLocaleString(
                        "vi-VN"
                      )}
                      đ
                    </div>
                    <div style={{ fontSize: 12, color: "#666", marginTop: 4, fontWeight: 500 }}>
                      Cọc (30%):{" "}
                      <span style={{ color: "#2F2F2F", fontWeight: 600 }}>
                        {depositAmount.toLocaleString("vi-VN")}đ
                      </span>
                    </div>
                  </Col>
                </Row>
              </div>
            </Card>

            {/* === Card 3: THỜI GIAN & ĐỊA ĐIỂM CHỤP === */}
            <Card
              title="3. Thời gian & Địa điểm chụp"
              style={{
                marginBottom: 20,
                borderRadius: 12,
                border: "1px solid #efebe4",
                boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
              }}
            >
              <Row gutter={16}>
                <Col xs={24} md={6}>
                  <Form.Item
                    label="Ngày chụp"
                    name="shoot_date"
                    rules={[{ required: true, message: "Vui lòng chọn ngày chụp" }]}
                  >
                    <DatePicker
                      size="large"
                      format="DD/MM/YYYY"
                      placeholder="Chọn ngày..."
                      style={{ width: "100%" }}
                      disabledDate={(current) => current && current < dayjs().startOf("day")}
                      cellRender={(current, info) => {
                        if (info.type !== "date") return info.originNode;
                        const special = getSpecialDayInfo(current);
                        const dotColor = special?.isClosed
                          ? "#cf1322"
                          : special?.isNational
                          ? "#fa541c"
                          : special?.isStudioHoliday
                          ? "#722ed1"
                          : special?.lunar?.isFirstDayOfMonth || special?.lunar?.isFullMoon
                          ? "#BFA16A"
                          : null;
                        return (
                          <div className="ant-picker-cell-inner" style={{ position: "relative" }}>
                            {current.date()}
                            {dotColor && (
                              <span
                                style={{
                                  position: "absolute",
                                  bottom: 1,
                                  left: "50%",
                                  transform: "translateX(-50%)",
                                  width: 5,
                                  height: 5,
                                  borderRadius: "50%",
                                  background: dotColor,
                                }}
                              />
                            )}
                          </div>
                        );
                      }}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={6}>
                  <Form.Item
                    label="Hình thức chụp"
                    name="shooting_type"
                    rules={[{ required: true, message: "Chọn hình thức chụp" }]}
                  >
                    <Select
                      size="large"
                      onChange={handleShootingTypeChange}
                      options={[
                        { value: "STUDIO", label: "Tại Studio" },
                        { value: "OUTDOOR", label: "Ngoại cảnh" },
                      ]}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={6}>
                  <Form.Item
                    label="Buổi chụp"
                    name="shooting_session"
                    rules={[{ required: true, message: "Vui lòng chọn buổi chụp" }]}
                  >
                    <Select
                      size="large"
                      placeholder="Chọn buổi..."
                      onChange={(val) => {
                        const def = SESSION_DEFAULT_HOURS[val] || SESSION_DEFAULT_HOURS.MORNING;
                        form.setFieldsValue({
                          custom_start_time: dayjs(def.start, "HH:mm"),
                          custom_end_time: dayjs(def.end, "HH:mm"),
                        });
                      }}
                      options={[
                        { value: "MORNING", label: "Sáng (08:00 – 12:00)" },
                        { value: "AFTERNOON", label: "Chiều (13:00 – 17:00)" },
                        { value: "EVENING", label: "Tối (17:30 – 21:30)" },
                        { value: "FULL_DAY", label: "Cả ngày (08:00 – 17:00)" },
                        { value: "CUSTOM", label: "Khung giờ tùy chỉnh" },
                      ]}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={6}>
                  <Form.Item
                    label={
                      <Space size={4}>
                        <span>Giờ Thời khóa biểu</span>
                        <Tooltip title="Có thể chỉnh giờ kết thúc dự kiến dài hơn (VD: cộng thêm thời gian đi lại ngoại cảnh) để quản lý trên Thời khóa biểu">
                          <InfoCircleOutlined style={{ color: "#BFA16A", fontSize: 12 }} />
                        </Tooltip>
                      </Space>
                    }
                  >
                    <Space.Compact style={{ width: "100%" }}>
                      <Form.Item name="custom_start_time" noStyle>
                        <TimePicker
                          format="HH:mm"
                          minuteStep={15}
                          size="large"
                          placeholder="Bắt đầu"
                          style={{ width: "50%" }}
                          needConfirm={false}
                        />
                      </Form.Item>
                      <Form.Item name="custom_end_time" noStyle>
                        <TimePicker
                          format="HH:mm"
                          minuteStep={15}
                          size="large"
                          placeholder="Kết thúc"
                          style={{ width: "50%" }}
                          needConfirm={false}
                        />
                      </Form.Item>
                    </Space.Compact>
                  </Form.Item>
                </Col>
              </Row>

              {/* Tóm tắt Lịch Studio + Ngày lễ / Âm lịch của ngày đang chọn */}
              {shootDate && (
                <div
                  style={{
                    background: selectedDaySpecial?.isClosed ? "#fff2f0" : "#FAF7F2",
                    border: `1px solid ${selectedDaySpecial?.isClosed ? "#ffa39e" : "#E8DED2"}`,
                    borderRadius: 10,
                    padding: "12px 14px",
                    marginBottom: 16,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      marginBottom: 8,
                    }}
                  >
                    <Space wrap size={6}>
                      <CalendarOutlined style={{ color: "#BFA16A" }} />
                      <strong style={{ fontSize: 13 }}>
                        Lịch ngày {shootDate.format("DD/MM/YYYY")}
                      </strong>
                      {selectedDaySpecial?.lunar && (
                        <Tag style={{ margin: 0, fontSize: 11.5 }}>
                          🌙 {selectedDaySpecial.lunar.fullLabel}
                          {selectedDaySpecial.lunar.holidayName
                            ? ` · ${selectedDaySpecial.lunar.holidayName}`
                            : ""}
                        </Tag>
                      )}
                      {selectedDaySpecial?.holiday && (
                        <Tag
                          color={
                            selectedDaySpecial.isClosed
                              ? "red"
                              : selectedDaySpecial.isNational
                              ? "volcano"
                              : "purple"
                          }
                          style={{ margin: 0, fontWeight: 600 }}
                        >
                          {selectedDaySpecial.isClosed
                            ? `🔒 Studio nghỉ: ${selectedDaySpecial.name}`
                            : `🎉 ${selectedDaySpecial.name}`}
                        </Tag>
                      )}
                    </Space>

                    <Button
                      type="link"
                      size="small"
                      style={{ padding: 0, color: "#8B7045", fontWeight: 600 }}
                      onClick={() => setTimetableModalOpen(true)}
                    >
                      Mở Thời khóa biểu →
                    </Button>
                  </div>

                  {selectedDaySpecial?.isClosed && (
                    <Alert
                      type="error"
                      showIcon
                      style={{ marginBottom: 8 }}
                      message="Lưu ý: Ngày này đang cấu hình Studio tạm nghỉ nhận lịch"
                      description={
                        selectedDaySpecial.holiday?.description ||
                        "Khách hàng không thể tự đặt ngày này. Admin chỉ nên tạo đơn nếu đã xác nhận sắp xếp ekip riêng."
                      }
                    />
                  )}

                  {selectedDaySpecial?.surchargeNote && !selectedDaySpecial?.isClosed && (
                    <div style={{ fontSize: 12, color: "#d46b08", marginBottom: 8, fontWeight: 500 }}>
                      ⚡ Ghi chú ngày lễ: {selectedDaySpecial.surchargeNote}
                    </div>
                  )}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    {daySessionStatuses.map((s) => {
                      const color =
                        s.state === "closed"
                          ? "red"
                          : s.state === "free"
                          ? "green"
                          : s.state === "partial"
                          ? "gold"
                          : "orange";
                      const labelText =
                        s.state === "closed"
                          ? `${s.label}: Nghỉ`
                          : s.state === "free"
                          ? `${s.label} (${s.range}): Trống`
                          : s.state === "partial"
                          ? `${s.label}: Trống từ ${s.freeAfter}`
                          : `${s.label} (${s.range}): Đã có ${s.count} đơn`;
                      const canPick = s.state === "free" || s.state === "partial";
                      return (
                        <Tag
                          key={s.key}
                          color={color}
                          style={{ cursor: canPick ? "pointer" : "default", margin: 0 }}
                          onClick={() => {
                            if (!canPick) return;
                            const def = SESSION_DEFAULT_HOURS[s.key];
                            form.setFieldsValue({
                              shooting_session: s.key,
                              custom_start_time: dayjs(s.freeAfter || def.start, "HH:mm"),
                              custom_end_time: dayjs(def.end, "HH:mm"),
                            });
                          }}
                        >
                          {labelText}
                        </Tag>
                      );
                    })}
                    {dayTimetableLoading && <LoadingOutlined style={{ color: "#BFA16A" }} />}
                  </div>

                  {visibleDayBookings.length > 0 && (
                    <div style={{ marginTop: 8, fontSize: 12, color: "#555" }}>
                      <span style={{ fontWeight: 600, marginRight: 6 }}>Các ca hiện có:</span>
                      {visibleDayBookings.map((b) => {
                        const st = getStatusConfig(b.status);
                        return (
                          <Tag key={b._id} color={st.color} style={{ marginBottom: 4, fontSize: 11.5 }}>
                            {b.start_time_str}–{b.end_time_str} ·{" "}
                            {b.customer_full_name || b.customer_id?.full_name || "Khách"} (
                            {b.shooting_type === "OUTDOOR" ? "Ngoại cảnh" : "Studio"})
                          </Tag>
                        );
                      })}
                    </div>
                  )}

                  {overlappingBookings.length > 0 && (
                    <Alert
                      type="warning"
                      showIcon
                      icon={<WarningOutlined />}
                      style={{ marginTop: 8 }}
                      message={`Khung giờ đang chọn bị trùng với ${overlappingBookings.length} đơn đã có trong ngày`}
                      description="Bạn vẫn có thể tạo đơn (VD: bố trí ekip song song) và điều chỉnh chi tiết giờ trên Thời khóa biểu."
                    />
                  )}
                </div>
              )}

              {/* Ghi chú điều phối Thời khóa biểu & Công tắc in giờ lên Hợp đồng */}
              <Row gutter={16} align="middle" style={{ marginBottom: 14 }}>
                <Col xs={24} md={14}>
                  <Form.Item
                    label={
                      <Space wrap size={8}>
                        <span>Ghi chú điều phối trên Thời khóa biểu</span>
                        {suggestedBufferMins > 0 && (
                          <Button
                            type="link"
                            size="small"
                            style={{ padding: 0, height: "auto", fontSize: 12, color: "#BFA16A", fontWeight: 600 }}
                            onClick={handleApplyTravelBuffer}
                          >
                            + Gợi ý cộng {suggestedBufferMins / 60}h đi lại (~{travelDistanceKm} km)
                          </Button>
                        )}
                      </Space>
                    }
                    name="schedule_note"
                    style={{ marginBottom: 8 }}
                  >
                    <Input
                      placeholder="VD: Bao gồm 3 tiếng di chuyển Bến Tre ↔ TP.HCM..."
                      prefix={<ClockCircleOutlined style={{ color: "#BFA16A" }} />}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={10}>
                  <div
                    style={{
                      background: "#FAF7F2",
                      border: "1px solid #E8DED2",
                      borderRadius: 8,
                      padding: "8px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 12.5, color: "#444" }}>
                      In giờ tùy chỉnh lên Hợp đồng PDF{" "}
                      <span style={{ color: "#888", fontSize: 11 }}>
                        (Tắt nếu chỉ cộng giờ đi lại nội bộ)
                      </span>
                    </span>
                    <Form.Item name="use_custom_time_on_contract" valuePropName="checked" noStyle>
                      <Switch size="small" />
                    </Form.Item>
                  </div>
                </Col>
              </Row>

              {/* Khu vực chụp (20 mốc 7 bậc) + Địa điểm Photon & OSRM */}
              {!isStudio && (
                <Form.Item
                  label={
                    <Space size={6}>
                      <span>Khu vực / Tỉnh thành tham khảo (Khung phụ thu 7 bậc)</span>
                      <Tooltip title="Chọn nhanh khu vực để áp dụng mốc cự ly tham khảo, hoặc nhập địa chỉ cụ thể bên dưới để đo km đường bộ OSRM chính xác.">
                        <InfoCircleOutlined style={{ color: "#BFA16A", fontSize: 12 }} />
                      </Tooltip>
                    </Space>
                  }
                  name="travel_destination_id"
                >
                  <Select
                    allowClear
                    showSearch
                    size="large"
                    placeholder="Chọn nhanh tỉnh/khu vực chụp (tùy chọn)..."
                    onChange={handleDestinationRegionChange}
                    filterOption={(input, option) =>
                      String(option?.label || "")
                        .toLocaleLowerCase("vi")
                        .includes(input.toLocaleLowerCase("vi"))
                    }
                  >
                    {SHOOTING_LOCATION_TIERS.map((tierGroup) => (
                      <Select.OptGroup
                        key={tierGroup.tier}
                        label={`${tierGroup.tierName} (${tierGroup.surchargeText})`}
                      >
                        {tierGroup.locations.map((city) => (
                          <Select.Option
                            key={city.id}
                            value={city.id}
                            label={`${city.name} (${city.surchargeText})`}
                          >
                            {city.name} — {city.referenceKm != null ? `~${city.referenceKm} km` : "Báo phí riêng"} ({tierGroup.surchargeText})
                          </Select.Option>
                        ))}
                      </Select.OptGroup>
                    ))}
                  </Select>
                </Form.Item>
              )}

              <Form.Item
                label={
                  <div className="location-label-wrapper">
                    <span>Địa điểm chụp</span>
                    {!isStudio && (
                      <Button
                        type="link"
                        size="small"
                        icon={<CarOutlined />}
                        loading={locationCalculating}
                        onClick={() => calculateAdminTravel(null, form.getFieldValue("location"))}
                        className="calc-travel-btn"
                      >
                        {locationCalculating ? "Đang tính..." : "Tính km & phụ thu tự động"}
                      </Button>
                    )}
                  </div>
                }
                name="location"
                rules={[{ required: true, message: "Vui lòng nhập địa điểm chụp" }]}
              >
                {!isStudio ? (
                  <AutoComplete
                    options={locationOptions}
                    onSearch={handleAdminAddressSearch}
                    onSelect={(value, option) => {
                      form.setFieldsValue({ location: value });
                      if (option?.coordinates) {
                        calculateAdminTravel(option.coordinates, value);
                      }
                    }}
                    placeholder="Nhập địa chỉ hoặc chọn từ gợi ý (VD: Bến Ninh Kiều, Cần Thơ)..."
                  >
                    <Input
                      size="large"
                      prefix={<EnvironmentOutlined style={{ color: "#BFA16A" }} />}
                      suffix={locationSearching ? <LoadingOutlined style={{ color: "#BFA16A" }} /> : null}
                    />
                  </AutoComplete>
                ) : (
                  <Input
                    disabled
                    placeholder="Cao Hiển Studio"
                    size="large"
                    prefix={<EnvironmentOutlined style={{ color: "#BFA16A" }} />}
                  />
                )}
              </Form.Item>

              {!isStudio && travelDistanceKm !== null && (
                <div className="travel-distance-badge">
                  <span>
                    🚗 Cự ly đường bộ: <strong>{travelDistanceKm} km</strong> một chiều (từ Trung tâm TP. Bến Tre
                    {travelPricingSource === "CITY_REFERENCE" ? " · mốc tham khảo" : " · tuyến OSRM"})
                  </span>
                  <Tag color={travelRequiresQuote ? "orange" : "gold"} style={{ margin: 0, fontWeight: 600 }}>
                    {getBandForDistance(travelDistanceKm)?.tierName || "Theo cự ly"}
                  </Tag>
                </div>
              )}

              {!isStudio && travelRequiresQuote && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 8 }}
                  message="Địa điểm vượt 250 km hoặc địa hình đèo — Cần tự nhập phụ thu thực tế"
                  description="Vui lòng nhập mức phụ thu di chuyển / lưu trú đã thỏa thuận với khách vào ô Phụ thu di chuyển bên dưới."
                />
              )}
            </Card>

            {/* === Card 4: TÀI CHÍNH & TRẠNG THÁI === */}
            <Card
              title="4. Tài chính & Trạng thái khởi tạo"
              style={{
                marginBottom: 20,
                borderRadius: 12,
                border: "1px solid #efebe4",
                boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
              }}
            >
              <Row gutter={16}>
                <Col xs={24} md={8}>
                  <Form.Item
                    label={
                      <Space size={4}>
                        <span>Phụ thu di chuyển</span>
                        <Tooltip title="Tự động tính theo cự ly đường bộ OSRM 7 bậc. Có thể điều chỉnh thủ công cho đơn Ngoại cảnh.">
                          <InfoCircleOutlined style={{ color: "#BFA16A", fontSize: 13 }} />
                        </Tooltip>
                      </Space>
                    }
                    name="travel_surcharge_amount"
                    extra={
                      !isStudio && travelDistanceKm !== null ? (
                        <span style={{ fontSize: 11, color: "#888" }}>
                          💡 Đã tính cho {travelDistanceKm} km.
                        </span>
                      ) : isStudio ? (
                        <span style={{ fontSize: 11, color: "#888" }}>
                          🏠 Chụp Studio: Miễn phụ thu (0đ)
                        </span>
                      ) : null
                    }
                  >
                    <InputNumber
                      style={{ width: "100%" }}
                      min={0}
                      step={50000}
                      size="large"
                      addonAfter="đ"
                      disabled={isStudio}
                      formatter={moneyFormatter}
                      parser={moneyParser}
                      onChange={handleTravelSurchargeChange}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={8}>
                  <Form.Item
                    label="Tổng tiền đơn hàng"
                    name="total_amount"
                    rules={[{ required: true, message: "Vui lòng nhập tổng tiền" }]}
                  >
                    <InputNumber
                      style={{ width: "100%" }}
                      min={0}
                      step={100000}
                      size="large"
                      addonAfter="đ"
                      formatter={moneyFormatter}
                      parser={moneyParser}
                      onChange={handleTotalAmountChange}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={8}>
                  <Form.Item
                    label="Tiền cọc quy định (30%)"
                    name="deposit_amount"
                    rules={[
                      { required: true, message: "Vui lòng nhập tiền cọc quy định" },
                      ({ getFieldValue }) => ({
                        validator(_, value) {
                          const total = Number(getFieldValue("total_amount") || 0);
                          if (Number(value || 0) <= total) return Promise.resolve();
                          return Promise.reject(new Error("Tiền cọc không được lớn hơn tổng tiền"));
                        },
                      }),
                    ]}
                  >
                    <InputNumber
                      style={{ width: "100%" }}
                      min={0}
                      step={50000}
                      size="large"
                      addonAfter="đ"
                      formatter={moneyFormatter}
                      parser={moneyParser}
                    />
                  </Form.Item>
                </Col>
              </Row>

              <Row gutter={16}>
                <Col xs={24}>
                  <Form.Item
                    label="Trạng thái khởi tạo đơn"
                    name="status"
                    rules={[{ required: true, message: "Vui lòng chọn trạng thái đơn" }]}
                  >
                    <Select
                      size="large"
                      onChange={(nextStatus) => {
                        if (nextStatus === "CONFIRMED") {
                          const dep = Number(form.getFieldValue("deposit_amount") || 0);
                          form.setFieldsValue({
                            paid_amount: dep,
                            payment_method: form.getFieldValue("payment_method") || "CASH",
                          });
                        }
                      }}
                      options={[
                        {
                          value: "WAITING_PAYMENT",
                          label: "Tạo đơn & Gửi hợp đồng — Chờ khách thanh toán cọc (WAITING_PAYMENT)",
                        },
                        {
                          value: "CONFIRMED",
                          label: "Đã chốt lịch — Khách đã thanh toán cọc trực tiếp (CONFIRMED)",
                        },
                      ]}
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* Ghi nhận thanh toán cọc (chỉ hiển thị khi Admin chốt lịch CONFIRMED ngay) */}
              {orderStatus === "CONFIRMED" && (
                <div
                  style={{
                    background: "#f6ffed",
                    border: "1px solid #b7eb8f",
                    borderRadius: 10,
                    padding: "16px 16px 8px",
                    marginTop: 4,
                  }}
                >
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: "#237804",
                      marginBottom: 12,
                    }}
                  >
                    ✓ Ghi nhận thanh toán cọc trực tiếp (Hệ thống sẽ tự sinh Hợp đồng PDF & mã QR)
                  </div>

                  <Row gutter={16}>
                    <Col xs={24} md={10}>
                      <Form.Item
                        label="Phương thức thanh toán"
                        name="payment_method"
                        rules={[{ required: true, message: "Chọn phương thức thanh toán" }]}
                      >
                        <Select
                          size="large"
                          options={[
                            { value: "CASH", label: "💵 Tiền mặt tại Studio" },
                            { value: "TRANSFER", label: "🏦 Chuyển khoản ngân hàng" },
                          ]}
                        />
                      </Form.Item>
                    </Col>

                    <Col xs={24} md={14}>
                      <Form.Item
                        label={
                          <Space size={8}>
                            <span>Số tiền khách đã thanh toán</span>
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: "auto", fontSize: 12 }}
                              onClick={() => form.setFieldsValue({ paid_amount: depositAmount })}
                            >
                              Cọc 30%
                            </Button>
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: "auto", fontSize: 12 }}
                              onClick={() => form.setFieldsValue({ paid_amount: totalAmount })}
                            >
                              Tất toán 100%
                            </Button>
                          </Space>
                        }
                        name="paid_amount"
                        rules={[
                          { required: true, message: "Vui lòng nhập số tiền khách đã thanh toán" },
                          () => ({
                            validator(_, value) {
                              if (totalAmount === 0 || Number(value || 0) > 0) {
                                return Promise.resolve();
                              }
                              return Promise.reject(
                                new Error("Số tiền đã thanh toán phải lớn hơn 0 khi chốt lịch")
                              );
                            },
                          }),
                        ]}
                      >
                        <InputNumber
                          style={{ width: "100%" }}
                          min={0}
                          step={50000}
                          size="large"
                          addonAfter="đ"
                          formatter={moneyFormatter}
                          parser={moneyParser}
                        />
                      </Form.Item>
                    </Col>

                    <Col xs={24}>
                      <Form.Item
                        label="Ghi chú đối soát thanh toán"
                        name="payment_note"
                        style={{ marginBottom: 12 }}
                      >
                        <Input placeholder="VD: Khách cọc tiền mặt tại quầy / Đã nhận chuyển khoản Vietcombank..." />
                      </Form.Item>
                    </Col>
                  </Row>

                  {totalAmount > 0 && (
                    <div
                      style={{
                        background: "#fff",
                        border: "1px solid #d9f7be",
                        borderRadius: 8,
                        padding: "10px 14px",
                        marginBottom: 8,
                        display: "flex",
                        gap: 28,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 11, color: "#888" }}>TỔNG TIỀN</div>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>
                          {totalAmount.toLocaleString("vi-VN")}đ
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: "#888" }}>ĐÃ THU</div>
                        <div style={{ fontWeight: 700, fontSize: 15, color: "#389e0d" }}>
                          {paidAmount.toLocaleString("vi-VN")}đ
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: "#888" }}>CÒN LẠI</div>
                        <div
                          style={{
                            fontWeight: 700,
                            fontSize: 15,
                            color: totalAmount - paidAmount > 0 ? "#cf1322" : "#389e0d",
                          }}
                        >
                          {Math.max(0, totalAmount - paidAmount).toLocaleString("vi-VN")}đ
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>

            {/* === Card 5: HỢP ĐỒNG & GHI CHÚ (đồng bộ AdminOrderDetail.jsx) === */}
            <Card
              title="5. Hợp đồng và Ghi chú"
              style={{
                marginBottom: 20,
                borderRadius: 12,
                border: "1px solid #efebe4",
                boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
              }}
            >
              <Form.Item
                label="Mẫu hợp đồng"
                name="contract_type"
                rules={[{ required: true, message: "Vui lòng chọn mẫu hợp đồng" }]}
              >
                <Select
                  size="large"
                  placeholder="Chọn mẫu dùng cho đơn này"
                  options={contractTypeOptions.map((option) => ({
                    value: option.contract_type,
                    label: `${option.display_name || option.original_name} · ${String(
                      option.file_type || "xlsx"
                    ).toUpperCase()}${option.is_fallback ? " · Mặc định" : ""}`,
                  }))}
                />
              </Form.Item>

              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item label="Ghi chú đơn hàng (nội bộ / yêu cầu khách)" name="note">
                    <TextArea
                      rows={3}
                      placeholder="VD: Khách gọi điện đặt lịch, yêu cầu ưu tiên phong cách phóng sự..."
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    label={
                      <Space size={8} wrap>
                        <span>Ghi chú / Điều khoản bổ sung hiển thị trên Hợp đồng</span>
                        {String(orderNoteValue || "").trim() && (
                          <Button
                            type="link"
                            size="small"
                            style={{ padding: 0, height: "auto", fontSize: 12, color: "#BFA16A", fontWeight: 600 }}
                            onClick={() => {
                              const currentContractNote = String(form.getFieldValue("contract_note") || "").trim();
                              const trimmedOrderNote = String(orderNoteValue || "").trim();
                              const nextValue = currentContractNote
                                ? (currentContractNote.includes(trimmedOrderNote)
                                  ? currentContractNote
                                  : `${currentContractNote}\n${trimmedOrderNote}`)
                                : trimmedOrderNote;
                              form.setFieldsValue({ contract_note: nextValue });
                              if (previewUrl) setPreviewStale(true);
                              message.success("Đã chép ghi chú đơn sang điều khoản hợp đồng!");
                            }}
                          >
                            Chép từ ghi chú đơn
                          </Button>
                        )}
                      </Space>
                    }
                    name="contract_note"
                  >
                    <TextArea
                      rows={3}
                      placeholder="Các điều khoản cam kết đặc biệt in vào hợp đồng PDF (nếu có)..."
                    />
                  </Form.Item>
                </Col>
              </Row>

              <div className="form-actions-bar" style={{ flexWrap: "wrap" }}>
                <Button size="large" onClick={() => navigate("/admin/orders")}>
                  Hủy
                </Button>

                <Button
                  size="large"
                  icon={<EyeOutlined />}
                  loading={previewing}
                  onClick={handlePreviewDraftPdf}
                  style={{ borderColor: "#BFA16A", color: "#8B7045", fontWeight: 600 }}
                >
                  Xem trước hợp đồng
                </Button>

                <Button
                  size="large"
                  icon={<CalendarOutlined />}
                  loading={loading}
                  onClick={async () => {
                    try {
                      const values = await form.validateFields();
                      await handleSubmit(values, "timetable");
                    } catch {
                      // Ant Design form validation
                    }
                  }}
                  style={{
                    borderColor: "#BFA16A",
                    color: "#8c6d2c",
                    background: "#FAF7F2",
                    fontWeight: 600,
                  }}
                >
                  Tạo đơn & Mở Thời khóa biểu
                </Button>

                <Button
                  size="large"
                  type="primary"
                  htmlType="submit"
                  icon={<SaveOutlined />}
                  loading={loading}
                  style={{ backgroundColor: "#BFA16A", borderColor: "#BFA16A", fontWeight: 600 }}
                >
                  {orderStatus === "CONFIRMED"
                    ? "Tạo đơn & Chốt lịch + Gửi mail xác nhận"
                    : "Tạo đơn & Gửi hợp đồng"}
                </Button>
              </div>
            </Card>
      </Form>

      {/* === Card 6: XEM TRƯỚC HỢP ĐỒNG PDF TRỰC TIẾP (đồng bộ AdminOrderDetail.jsx) === */}
      <div ref={previewSectionRef} className="preview-container">
        <Card
          bordered={false}
          className="preview-card"
          title={
            <div className="preview-header-bar">
              <div className="preview-header-left">
                <FilePdfOutlined style={{ color: "#BFA16A", fontSize: 20 }} />
                <span style={{ fontWeight: 700, fontSize: 16 }}>
                  6. Xem trước Hợp đồng (Live PDF)
                </span>
                {previewStale && previewUrl && (
                  <Tag color="gold" style={{ margin: 0, fontWeight: 500 }}>
                    Dữ liệu đã thay đổi — bấm Cập nhật xem trước
                  </Tag>
                )}
              </div>
              <Space wrap>
                <Button
                  icon={<EyeOutlined />}
                  onClick={handlePreviewDraftPdf}
                  loading={previewing}
                  style={{ borderColor: "#BFA16A", color: "#8B7045" }}
                >
                  {previewUrl ? "Cập nhật xem trước" : "Xem trước hợp đồng"}
                </Button>
              </Space>
            </div>
          }
        >
          <div className="pdf-viewer-frame">
            {previewing ? (
              <div className="pdf-placeholder">
                <Spin size="large" tip="Đang điền dữ liệu vào mẫu và sinh file PDF xem trước..." />
              </div>
            ) : previewUrl ? (
              <iframe title="PDF Preview Hợp đồng nháp" src={previewUrl} className="pdf-iframe" />
            ) : (
              <div className="pdf-placeholder">
                <FileDoneOutlined style={{ fontSize: 48, color: "#d9d9d9", marginBottom: 16 }} />
                <p style={{ fontSize: 15, color: "#595959", fontWeight: 500 }}>
                  Chưa có bản xem trước hợp đồng
                </p>
                <p
                  style={{
                    fontSize: 13,
                    color: "#8c8c8c",
                    maxWidth: 480,
                    margin: "0 auto 16px",
                  }}
                >
                  Điền thông tin đơn phía trên rồi bấm{" "}
                  <strong>"Xem trước hợp đồng"</strong> để kiểm tra trực tiếp file PDF sinh từ mẫu
                  hợp đồng trước khi lưu đơn.
                </p>
                <Button
                  type="primary"
                  icon={<EyeOutlined />}
                  onClick={handlePreviewDraftPdf}
                  style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
                >
                  Xem trước hợp đồng
                </Button>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Modal xác nhận khi tạo đơn CONFIRMED thành công kèm QR & Link hợp đồng */}
      <Modal
        open={Boolean(confirmedResult)}
        onCancel={() => {
          const targetId = confirmedResult?.bookingId;
          setConfirmedResult(null);
          navigate(targetId ? `/admin/orders/${targetId}` : "/admin/orders");
        }}
        footer={[
          <Button
            key="timetable"
            icon={<CalendarOutlined />}
            style={{ borderColor: "#BFA16A", color: "#8B7045" }}
            onClick={() => {
              setConfirmedResult(null);
              navigate("/admin/timetable");
            }}
          >
            Mở Thời khóa biểu
          </Button>,
          <Button
            key="detail"
            type="primary"
            style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
            onClick={() => {
              const targetId = confirmedResult?.bookingId;
              setConfirmedResult(null);
              navigate(targetId ? `/admin/orders/${targetId}` : "/admin/orders");
            }}
          >
            Xem chi tiết đơn & PDF
          </Button>,
        ]}
        centered
        width={560}
      >
        {confirmedResult && (
          <div style={{ textAlign: "center", padding: "12px 8px 4px" }}>
            <CheckCircleOutlined style={{ fontSize: 48, color: "#52c41a", marginBottom: 10 }} />
            <Title level={4} style={{ marginBottom: 6 }}>
              {confirmedResult.status === "CONFIRMED"
                ? "Tạo đơn & Chốt lịch thành công!"
                : "Tạo đơn & Gửi hợp đồng thành công!"}
            </Title>
            <Text type="secondary" style={{ display: "block", marginBottom: 14 }}>
              {confirmedResult.status === "CONFIRMED" ? (
                <>
                  Đã ghi nhận thanh toán{" "}
                  <strong>{Number(confirmedResult.paidAmount || 0).toLocaleString("vi-VN")}đ</strong> (
                  {confirmedResult.paymentMethod === "TRANSFER" ? "Chuyển khoản" : "Tiền mặt"}) và sinh
                  hợp đồng điện tử kèm mã QR.
                </>
              ) : (
                <>
                  Đơn ở trạng thái <strong>Đã gửi HĐ / Chờ cọc</strong> (cọc quy định:{" "}
                  <strong>{Number(confirmedResult.depositAmount || 0).toLocaleString("vi-VN")}đ</strong>)
                  và đã sinh hợp đồng điện tử kèm mã QR.
                </>
              )}
            </Text>

            {confirmedResult.emailNotification?.sent ? (
              <Alert
                type="success"
                showIcon
                style={{ textAlign: "left", marginBottom: 16 }}
                message={
                  confirmedResult.status === "CONFIRMED"
                    ? `Đã gửi email xác nhận đặt cọc kèm hợp đồng tới ${confirmedResult.emailNotification.recipient}`
                    : `Đã gửi email link & mã QR hợp đồng tới ${confirmedResult.emailNotification.recipient}`
                }
              />
            ) : (
              <Alert
                type="warning"
                showIcon
                style={{ textAlign: "left", marginBottom: 16 }}
                message="Chưa gửi được email tự động (khách chưa cung cấp email hợp lệ)"
                description="Vui lòng sao chép Link hợp đồng hoặc lưu ảnh QR bên dưới để gửi trực tiếp cho khách qua Zalo."
              />
            )}

            {confirmedResult.qrCode && (
              <div className="contract-result-qr-box">
                <img
                  src={confirmedResult.qrCode}
                  alt="QR Hợp đồng"
                  style={{ width: 176, height: 176, display: "block", objectFit: "contain", margin: "0 auto" }}
                />
                <div style={{ fontSize: 12, color: "#8c8c8c", marginTop: 8 }}>
                  Quét QR để khách tra cứu hợp đồng trực tuyến
                </div>
              </div>
            )}

            <Descriptions bordered column={1} size="small" style={{ textAlign: "left", marginBottom: 14 }}>
              <Descriptions.Item label="Mã đơn">#{confirmedResult.orderCode}</Descriptions.Item>
              <Descriptions.Item label="Link hợp đồng">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Input value={confirmedResult.contractLink} readOnly size="small" />
                  <Tooltip title="Sao chép link">
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => {
                        navigator.clipboard.writeText(confirmedResult.contractLink || "");
                        message.success("Đã sao chép link hợp đồng!");
                      }}
                    />
                  </Tooltip>
                </div>
              </Descriptions.Item>
            </Descriptions>

            <Space>
              {confirmedResult.pdfUrl && (
                <a href={confirmedResult.pdfUrl} target="_blank" rel="noreferrer">
                  <Button icon={<FileDoneOutlined />}>Tải / Xem file PDF</Button>
                </a>
              )}
              {confirmedResult.contractLink && (
                <a href={confirmedResult.contractLink} target="_blank" rel="noreferrer">
                  <Button style={{ borderColor: "#BFA16A", color: "#8B7045" }}>
                    Mở trang hợp đồng
                  </Button>
                </a>
              )}
            </Space>
          </div>
        )}
      </Modal>

      {/* Widget Thời khóa biểu nổi: tra cứu & chọn nhanh ngày/ca trống */}
      <TimetableWidget
        open={timetableModalOpen}
        onOpenChange={setTimetableModalOpen}
        initialDate={shootDateStr}
        onSelectSlot={({ date, session }) => {
          const def = session ? SESSION_DEFAULT_HOURS[session] : null;
          const values = { shoot_date: dayjs(date) };
          if (session && def) {
            values.shooting_session = session;
            values.custom_start_time = dayjs(def.start, "HH:mm");
            values.custom_end_time = dayjs(def.end, "HH:mm");
          }
          form.setFieldsValue(values);
          message.success(`Đã áp dụng ngày ${dayjs(date).format("DD/MM/YYYY")} từ Thời khóa biểu!`);
        }}
      />
    </div>
  );
};

export default OrdersCreate;
