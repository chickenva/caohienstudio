/**
 * AdminOrderDetail.jsx
 * Trang hợp nhất Quản lý chi tiết đơn đặt lịch & Biên tập hợp đồng:
 * - Đầu trang: Form chỉnh sửa thông tin đơn (khách hàng, dịch vụ, lịch chụp, địa điểm, tài chính, ghi chú)
 * - Cuối trang: Trình xem trước hợp đồng PDF trực tiếp, cho phép cập nhật tức thì và tạo hợp đồng kèm mã QR.
 */
import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Typography,
  Card,
  Form,
  Input,
  InputNumber,
  DatePicker,
  TimePicker,
  Switch,
  Select,
  AutoComplete,
  Button,
  Space,
  Row,
  Col,
  Tag,
  Divider,
  Alert,
  Spin,
  message,
  Tooltip,
  Modal,
  Descriptions,
} from "antd";
import {
  ArrowLeftOutlined,
  SaveOutlined,
  EyeOutlined,
  FileDoneOutlined,
  CopyOutlined,
  QrcodeOutlined,
  FilePdfOutlined,
  CarOutlined,
  LoadingOutlined,
  EnvironmentOutlined,
  UserOutlined,
  PhoneOutlined,
  MailOutlined,
  InfoCircleOutlined,
  CheckCircleOutlined,
  ExclamationCircleFilled,
  CalendarOutlined,
  ClockCircleOutlined,
} from "@ant-design/icons";
import { useNavigate, useParams } from "react-router-dom";
import axios from "axios";
import dayjs from "dayjs";
import { getBandForDistance } from "../../utils/shootingLocations";
import { getStatusConfig, getBookingSchedulePhase, formatBookingCode, formatCustomerSessionLabel } from "../../utils/bookingStatus";
import TimetableWidget, { useTimetableWidgetState } from "../../components/admin/TimetableWidget";
import "./AdminOrderDetail.css";

const { Title, Text } = Typography;

const API_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");

const getToken = () => localStorage.getItem("token");

const SESSION_LABELS = {
  MORNING: "Buổi sáng (08:00 - 12:00)",
  AFTERNOON: "Buổi chiều (13:00 - 17:00)",
  EVENING: "Buổi tối (17:30 - 21:30)",
  FULL_DAY: "Cả ngày (08:00 - 17:00)",
  CUSTOM: "Khung giờ tùy chỉnh",
};

const SESSION_SHORT_NAMES = {
  MORNING: "Buổi sáng",
  AFTERNOON: "Buổi chiều",
  EVENING: "Buổi tối",
  FULL_DAY: "Cả ngày",
  CUSTOM: "Khung giờ",
};

const SESSION_DEFAULT_HOURS = {
  MORNING: { start: "08:00", end: "12:00" },
  AFTERNOON: { start: "13:00", end: "17:00" },
  EVENING: { start: "17:30", end: "21:30" },
  FULL_DAY: { start: "08:00", end: "17:00" },
  CUSTOM: { start: "08:00", end: "12:00" },
};

const getServiceId = (service) => String(service?._id || service || "");

const getBookingMainServiceIds = (b) =>
  new Set([
    ...(b?.original_service_ids || []),
    b?.service_id,
  ].map(getServiceId).filter(Boolean));

const getBookingAddons = (b) => {
  const mainIds = getBookingMainServiceIds(b);
  return (b?.extra_service_ids || []).filter((s) => {
    if (mainIds.has(getServiceId(s))) return false;
    if (!s || typeof s !== "object" || (!("allow_addon" in s) && !("category" in s))) return true;
    const name = (s.name || "").toLocaleLowerCase("vi");
    return s.allow_addon === true || s.category === "PRINT" ||
      name.includes("gói lẻ lễ tối") || name.includes("gói thêm flycam");
  });
};

const getAddonServicesForMain = (services, mainServiceIds = []) => {
  const selectedIds = new Set(mainServiceIds.map(String));
  const selectedMains = services.filter((s) => selectedIds.has(String(s._id)));
  const addons = services.filter(
    (s) => !selectedIds.has(String(s._id)) && (s.allow_addon === true || s.category === "PRINT")
  );

  selectedMains.forEach((s) => {
    const mainName = (s.name || "").toLocaleLowerCase("vi");
    if (mainName.includes("chụp truyền thống") || mainName.includes("combo")) {
      const evening = services.find((item) => (item.name || "").toLocaleLowerCase("vi").includes("gói lẻ lễ tối"));
      if (evening && !addons.some((item) => String(item._id) === String(evening._id))) addons.push(evening);
    }
    if (mainName.includes("quay") || mainName.includes("combo")) {
      const flycam = services.find((item) => (item.name || "").toLocaleLowerCase("vi").includes("gói thêm flycam"));
      if (flycam && !addons.some((item) => String(item._id) === String(flycam._id))) addons.push(flycam);
    }
  });

  const uniqueAddons = addons.filter(
    (item, index, all) => all.findIndex((cand) => String(cand._id) === String(item._id)) === index
  );
  uniqueAddons.sort((a, b) => {
    const aSp = ["gói lẻ lễ tối", "gói thêm flycam"].some((n) => (a.name || "").toLocaleLowerCase("vi").includes(n));
    const bSp = ["gói lẻ lễ tối", "gói thêm flycam"].some((n) => (b.name || "").toLocaleLowerCase("vi").includes(n));
    return aSp === bSp ? 0 : aSp ? -1 : 1;
  });
  return uniqueAddons;
};

export default function AdminOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [form] = Form.useForm();
  const previewSectionRef = useRef(null);

  const [booking, setBooking] = useState(null);
  const [loading, setLoading] = useState(true);
  const [servicesList, setServicesList] = useState([]);
  const [contractTypeOptions, setContractTypeOptions] = useState([]);
  const [servicesLoading, setServicesLoading] = useState(false);

  // Form watchers & state
  const editShootingType = Form.useWatch("shooting_type", form);
  const editNoteValue = Form.useWatch("note", form);
  const editTotalAmountVal = Form.useWatch("total_amount", form);
  const editDepositAmountVal = Form.useWatch("deposit_amount", form);
  const watchedDepositPercent = Form.useWatch("deposit_percent", form);
  const editDepositPercent =
    Number(editTotalAmountVal) > 0 && editDepositAmountVal !== undefined && editDepositAmountVal !== null
      ? Math.min(100, Math.max(0, Math.round((Number(editDepositAmountVal) / Number(editTotalAmountVal)) * 100)))
      : (watchedDepositPercent || 30);
  const [selectedMainService, setSelectedMainService] = useState([]);
  const [selectedAddonIds, setSelectedAddonIds] = useState([]);
  const [isDirty, setIsDirty] = useState(false);

  // Địa điểm & cự ly OSRM
  const [editLocationOptions, setEditLocationOptions] = useState([]);
  const [editLocationSearching, setEditLocationSearching] = useState(false);
  const [editLocationCalculating, setEditLocationCalculating] = useState(false);
  const [editTravelDistanceKm, setEditTravelDistanceKm] = useState(null);
  const [editTravelPricingSource, setEditTravelPricingSource] = useState("");
  const [editTravelCoordinates, setEditTravelCoordinates] = useState(null);
  const editSearchTimeout = useRef(null);

  // PDF Preview & Contract Creation state
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [savingInfo, setSavingInfo] = useState(false);
  const [creatingContract, setCreatingContract] = useState(false);
  const [contractResult, setContractResult] = useState(null);
  const [contractSuccessModalOpen, setContractSuccessModalOpen] = useState(false);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [timetableModalOpen, setTimetableModalOpen] = useTimetableWidgetState();
  const lastSentSnapshotRef = useRef(null);

  // Cảnh báo người dùng khi đóng tab/reload trình duyệt nếu có thay đổi chưa lưu
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const buildCurrentOverrides = useCallback(() => {
    const values = form.getFieldsValue();
    const sessionKey = values.shooting_session || "";
    const startStr = values.custom_start_time ? values.custom_start_time.format("HH:mm") : null;
    const endStr = values.custom_end_time ? values.custom_end_time.format("HH:mm") : null;

    let sessionDisplay = sessionKey ? (SESSION_LABELS[sessionKey] || sessionKey) : "";
    if (sessionKey && (values.use_custom_time_on_contract || sessionKey === "CUSTOM") && startStr && endStr) {
      const shortName = SESSION_SHORT_NAMES[sessionKey];
      sessionDisplay =
        shortName && sessionKey !== "CUSTOM"
          ? `${shortName} (${startStr} - ${endStr})`
          : `Khung giờ: ${startStr} - ${endStr}`;
    }

    return {
      customer_name: values.customer_full_name?.trim(),
      customer_phone: values.customer_phone?.trim(),
      customer_email: values.customer_email?.trim() || "",
      shoot_date: values.shoot_date ? values.shoot_date.format("DD/MM/YYYY") : "",
      ...(sessionDisplay ? { shooting_session: sessionDisplay } : {}),
      location: values.location?.trim(),
      contract_note: values.contract_note ?? "",
    };
  }, [form]);

  const fetchPreviewBlob = useCallback(
    async (overrides = {}, { silent = false } = {}) => {
      setPreviewing(true);
      try {
        const res = await axios.post(`${API_URL}/bookings/${id}/preview-contract-pdf`, overrides, {
          headers: { Authorization: `Bearer ${getToken()}` },
          responseType: "blob",
        });
        const pdfBlob = new Blob([res.data], { type: "application/pdf" });
        const nextUrl = URL.createObjectURL(pdfBlob);
        setPreviewUrl((prev) => {
          if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
          return nextUrl;
        });
        return true;
      } catch (err) {
        if (!silent) {
          console.error("Lỗi xem trước PDF:", err);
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
        }
        return false;
      } finally {
        setPreviewing(false);
      }
    },
    [id]
  );

  // Tải dữ liệu ban đầu (danh mục dịch vụ & thông tin đơn hàng)
  useEffect(() => {
    let cancelled = false;

    const loadInitialData = async () => {
      setLoading(true);
      setServicesLoading(true);
      try {
        const [servicesRes, bookingRes, templatesRes] = await Promise.all([
          axios.get(`${API_URL}/services/admin/all`, {
            headers: { Authorization: `Bearer ${getToken()}` },
          }),
          axios.get(`${API_URL}/bookings/admin/${id}/contract-editor`, {
            headers: { Authorization: `Bearer ${getToken()}` },
          }),
          axios.get(`${API_URL}/website/admin/contract-templates`, {
            headers: { Authorization: `Bearer ${getToken()}` },
          }),
        ]);

        if (cancelled) return;

        const catalog = Array.isArray(servicesRes.data)
          ? servicesRes.data
          : servicesRes.data?.services || servicesRes.data?.data || [];
        setServicesList(catalog);

        const data = bookingRes.data;
        const templateOptions = templatesRes.data?.options || [];
        setContractTypeOptions(templateOptions);
        setBooking(data);
        lastSentSnapshotRef.current = data;

        const total = data.total_amount || 0;
        const depositPct = data.deposit_percent ?? 30;
        const depositAmt =
          data.deposit_amount !== undefined && data.deposit_amount !== null
            ? data.deposit_amount
            : Math.round((total * depositPct) / 100);

        const mainSvcIds = data.original_service_ids?.length
          ? data.original_service_ids.map(getServiceId).filter(Boolean)
          : data.service_id
          ? [getServiceId(data.service_id)]
          : [];

        const allowedAddonIds = new Set(
          getAddonServicesForMain(catalog, mainSvcIds).map((s) => String(s._id))
        );
        const catalogServiceIds = new Set(catalog.map((s) => String(s._id)));
        const addonIds = getBookingAddons(data)
          .map(getServiceId)
          .filter((svcId) => svcId && (allowedAddonIds.has(svcId) || !catalogServiceIds.has(svcId)));

        setSelectedMainService(mainSvcIds);
        setSelectedAddonIds(addonIds);
        setEditTravelDistanceKm(data.travel_distance_km ?? null);
        setEditTravelPricingSource(data.travel_pricing_source || "");
        setEditTravelCoordinates(
          data.travel_destination_coordinates?.lat != null && data.travel_destination_coordinates?.lon != null
            ? data.travel_destination_coordinates
            : null
        );

        const customerName = data.customer_full_name || data.customer_id?.full_name || "";
        const customerPhone = data.customer_phone || data.customer_id?.phone || "";
        const rawCustomerEmail = data.customer_email || data.customer_id?.email || "";
        const customerEmail = rawCustomerEmail.toLowerCase().endsWith("@caohienstudio.local")
          ? ""
          : rawCustomerEmail;
        const resolvedContractType =
          data.contract_type || (templateOptions.length === 1 ? templateOptions[0].contract_type : undefined);

        const startMoment = data.start_time ? dayjs(data.start_time) : null;
        const endMomentRaw = data.end_time ? dayjs(data.end_time) : null;
        const hasSession = Boolean(data.shooting_session);
        const defaultHours = SESSION_DEFAULT_HOURS[data.shooting_session || "MORNING"] || SESSION_DEFAULT_HOURS.MORNING;
        const startHHmm = startMoment ? startMoment.format("HH:mm") : defaultHours.start;
        const endHHmm =
          endMomentRaw && startMoment && endMomentRaw.valueOf() > startMoment.valueOf()
            ? endMomentRaw.format("HH:mm")
            : defaultHours.end;

        form.setFieldsValue({
          customer_full_name: customerName,
          customer_phone: customerPhone,
          customer_email: customerEmail,
          service_ids: mainSvcIds,
          extra_service_ids: addonIds,
          shoot_date: startMoment,
          shooting_type: data.shooting_type || "STUDIO",
          shooting_session: data.shooting_session || undefined,
          custom_start_time: hasSession ? dayjs(startHHmm, "HH:mm") : undefined,
          custom_end_time: hasSession ? dayjs(endHHmm, "HH:mm") : undefined,
          schedule_note: data.schedule_note || "",
          use_custom_time_on_contract: Boolean(data.use_custom_time_on_contract),
          location: data.location || (data.shooting_type === "STUDIO" ? "Cao Hiển Studio" : ""),
          travel_surcharge_amount: data.travel_surcharge_amount || 0,
          deposit_percent: depositPct,
          total_amount: total,
          deposit_amount: depositAmt,
          note: data.note || "",
          contract_note: data.contract_note || "",
          contract_type: resolvedContractType,
        });

        setIsDirty(false);

        const canRenderInitialPreview =
          Boolean(data.contract_file_url || data.contract_token) ||
          (mainSvcIds.length > 0 &&
            Boolean(customerName.trim()) &&
            Boolean(customerPhone.trim()) &&
            Boolean(data.start_time) &&
            data.travel_surcharge_status !== "QUOTE_REQUIRED" &&
            Boolean(resolvedContractType || templateOptions.length <= 1));

        if (canRenderInitialPreview) {
          fetchPreviewBlob({}, { silent: true });
        }
      } catch (err) {
        if (cancelled) return;
        console.error("Lỗi tải chi tiết đơn:", err);
        message.error(err.response?.data?.message || "Không thể tải dữ liệu đơn đặt lịch.");
        navigate("/admin/orders", { replace: true });
      } finally {
        if (!cancelled) {
          setLoading(false);
          setServicesLoading(false);
        }
      }
    };

    loadInitialData();

    return () => {
      cancelled = true;
    };
  }, [id, form, navigate, fetchPreviewBlob]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  // Helper tính tiền dịch vụ
  const calculateServiceSubtotal = useCallback(
    (mainSvcIds, addonIds) => {
      const mainPrice = servicesList
        .filter((s) => (mainSvcIds || []).map(String).includes(String(s._id)))
        .reduce((sum, s) => sum + Number(s.base_price || 0), 0);
      const addonPrice = servicesList
        .filter((s) => (addonIds || []).map(String).includes(String(s._id)))
        .reduce((sum, s) => sum + Number(s.base_price || 0), 0);
      return mainPrice + addonPrice;
    },
    [servicesList]
  );

  const recalcTotalFromServices = useCallback(
    (mainSvcIds, addonIds) => {
      return (
        calculateServiceSubtotal(mainSvcIds, addonIds) +
        Number(form.getFieldValue("travel_surcharge_amount") || 0)
      );
    },
    [calculateServiceSubtotal, form]
  );

  const isConfirmedOrder = booking?.status === "CONFIRMED";

  const handleMainServiceChange = (svcIds) => {
    setIsDirty(true);
    setSelectedMainService(svcIds);
    const allowedAddonIds = new Set(
      getAddonServicesForMain(servicesList, svcIds).map((s) => String(s._id))
    );
    const retainedAddonIds = selectedAddonIds.filter((aid) => allowedAddonIds.has(String(aid)));
    setSelectedAddonIds(retainedAddonIds);
    form.setFieldsValue({ extra_service_ids: retainedAddonIds });

    const total = recalcTotalFromServices(svcIds, retainedAddonIds);
    const pct = form.getFieldValue("deposit_percent") || 30;
    // Với đơn đã CONFIRMED, giữ nguyên tiền cọc khách đã thanh toán để PDF khớp Payment thực tế
    form.setFieldsValue({
      total_amount: total,
      ...(isConfirmedOrder ? {} : { deposit_amount: Math.round((total * pct) / 100) }),
    });
  };

  const handleAddonServicesChange = (ids) => {
    setIsDirty(true);
    setSelectedAddonIds(ids);
    const total = recalcTotalFromServices(selectedMainService, ids);
    const pct = form.getFieldValue("deposit_percent") || 30;
    form.setFieldsValue({
      total_amount: total,
      ...(isConfirmedOrder ? {} : { deposit_amount: Math.round((total * pct) / 100) }),
    });
  };

  const handleTotalAmountChange = (val) => {
    setIsDirty(true);
    if (!isConfirmedOrder) {
      const pct = form.getFieldValue("deposit_percent") || 30;
      form.setFieldsValue({ deposit_amount: Math.round(((val || 0) * pct) / 100) });
    }
  };

  const handleTravelSurchargeChange = (val) => {
    setIsDirty(true);
    const amount = Math.max(0, Number(val || 0));
    const total = calculateServiceSubtotal(selectedMainService, selectedAddonIds) + amount;
    const pct = form.getFieldValue("deposit_percent") || 30;
    form.setFieldsValue({
      travel_surcharge_amount: amount,
      total_amount: total,
      ...(isConfirmedOrder ? {} : { deposit_amount: Math.round((total * pct) / 100) }),
    });
  };

  const handleShootingTypeChange = (type) => {
    setIsDirty(true);
    if (type === "STUDIO") {
      form.setFieldsValue({
        location: "Cao Hiển Studio",
        travel_surcharge_amount: 0,
      });
      setEditTravelDistanceKm(0);
      setEditTravelPricingSource("NOT_APPLICABLE");
      setEditTravelCoordinates(null);
      handleTravelSurchargeChange(0);
    } else {
      if (form.getFieldValue("location") === "Cao Hiển Studio") {
        form.setFieldsValue({ location: "" });
      }
      setEditTravelDistanceKm(null);
      setEditTravelPricingSource("");
      setEditTravelCoordinates(null);
    }
  };

  // Tìm địa chỉ qua Photon API
  const handleAdminAddressSearch = (searchText) => {
    if (!searchText || searchText.trim().length < 2) {
      setEditLocationOptions([]);
      return;
    }
    if (editSearchTimeout.current) clearTimeout(editSearchTimeout.current);

    editSearchTimeout.current = setTimeout(async () => {
      setEditLocationSearching(true);
      try {
        const query = encodeURIComponent(searchText.trim());
        const url = `https://photon.komoot.io/api/?q=${query}&limit=15&lang=default&bbox=102.14,8.56,109.46,23.39`;
        const res = await axios.get(url);
        if (res.data?.features) {
          const suggestions = res.data.features
            .filter((f) => f.properties?.countrycode === "VN")
            .map((f, idx) => {
              const p = f.properties;
              const parts = [p.name, p.street, p.district, p.city || p.state, p.country].filter(Boolean);
              const uniqueParts = [];
              parts.forEach((item) => {
                if (!uniqueParts.some((u) => u.toLowerCase().trim() === item.toLowerCase().trim())) {
                  uniqueParts.push(item);
                }
              });
              const label = uniqueParts.join(", ");
              return {
                value: label,
                label: label,
                key: `${label}-${idx}`,
                coordinates: Array.isArray(f.geometry?.coordinates)
                  ? { lon: Number(f.geometry.coordinates[0]), lat: Number(f.geometry.coordinates[1]) }
                  : null,
              };
            })
            .filter((item) => Boolean(item.coordinates));
          setEditLocationOptions(suggestions);
        }
      } catch (err) {
        console.error("Lỗi tìm kiếm địa chỉ Photon:", err);
      } finally {
        setEditLocationSearching(false);
      }
    }, 350);
  };

  // Tính cự ly OSRM
  const calculateAdminTravel = async (coords, customText) => {
    const locText = customText || form.getFieldValue("location");
    if (!coords && (!locText || !locText.trim())) {
      message.warning("Vui lòng nhập địa điểm chụp ngoại cảnh trước khi tính.");
      return;
    }

    setEditLocationCalculating(true);
    try {
      let targetCoords = coords;
      if (!targetCoords && locText) {
        const query = encodeURIComponent(locText.trim());
        const url = `https://photon.komoot.io/api/?q=${query}&limit=3&lang=default&bbox=102.14,8.56,109.46,23.39`;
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
        message.warning("Không tìm thấy tọa độ đường bộ cho địa điểm này. Bạn có thể tự điền số tiền phụ thu.");
        return;
      }

      setEditTravelCoordinates(targetCoords);
      const res = await axios.post(`${API_URL}/bookings/travel-estimate`, {
        destination_coordinates: targetCoords,
      });

      const estimate = res.data;
      if (estimate) {
        setEditTravelDistanceKm(estimate.distanceKm);
        setEditTravelPricingSource(estimate.source || "OSRM_ROUTE");

        const newAmount = Number(estimate.surchargeAmount || 0);
        form.setFieldsValue({ travel_surcharge_amount: newAmount });

        const total = calculateServiceSubtotal(selectedMainService, selectedAddonIds) + newAmount;
        const pct = form.getFieldValue("deposit_percent") || 30;
        form.setFieldsValue({
          total_amount: total,
          ...(isConfirmedOrder ? {} : { deposit_amount: Math.round((total * pct) / 100) }),
        });

        setIsDirty(true);
        message.success(`Đã tính cự ly: ${estimate.distanceKm} km · Phụ thu tự động: ${estimate.surchargeText}`);
      }
    } catch (err) {
      console.error("Lỗi tính phụ thu OSRM:", err);
      message.error("Không thể kết nối dịch vụ tính tuyến. Bạn có thể tự điều chỉnh phụ thu thủ công.");
    } finally {
      setEditLocationCalculating(false);
    }
  };

  // 3. Hàm lưu thông tin đơn hàng
  const saveBookingInfo = async (silent = false) => {
    const values = await form.validateFields();
    setSavingInfo(true);
    try {
      const surchargeAmount = Number(values.travel_surcharge_amount || 0);
      const surchargeStatus =
        values.shooting_type === "STUDIO" || surchargeAmount === 0 ? "NOT_APPLICABLE" : "ESTIMATED";

      const payload = {
        ...values,
        customer_full_name: values.customer_full_name?.trim(),
        customer_phone: values.customer_phone?.trim(),
        customer_email: values.customer_email?.trim() || "",
        travel_surcharge_amount: surchargeAmount,
        travel_surcharge_status: surchargeStatus,
        shoot_date: values.shoot_date ? values.shoot_date.format("YYYY-MM-DD") : undefined,
        custom_start_time: values.custom_start_time ? values.custom_start_time.format("HH:mm") : undefined,
        custom_end_time: values.custom_end_time ? values.custom_end_time.format("HH:mm") : undefined,
        schedule_note: values.schedule_note?.trim() || "",
        use_custom_time_on_contract: Boolean(values.use_custom_time_on_contract),
        travel_distance_km: editTravelDistanceKm,
        travel_pricing_source: editTravelPricingSource,
        ...(editTravelCoordinates ? { travel_destination_coordinates: editTravelCoordinates } : {}),
        skip_contract_sync: Boolean(silent),
      };

      const res = await axios.put(`${API_URL}/bookings/${id}/info`, payload, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });

      setBooking(res.data?.booking || res.data);
      setIsDirty(false);
      if (!silent) {
        await fetchPreviewBlob(buildCurrentOverrides(), { silent: true });
        message.success("Cập nhật thông tin và đồng bộ hợp đồng thành công!");
      }
      return true;
    } catch (err) {
      if (err?.errorFields) {
        message.error("Vui lòng kiểm tra lại các trường thông tin bắt buộc!");
        return false;
      }
      message.error(err.response?.data?.message || "Không thể cập nhật thông tin đơn hàng.");
      return false;
    } finally {
      setSavingInfo(false);
    }
  };

  // 4. Xem trước hợp đồng PDF trực tiếp
  const handlePreviewPdf = async () => {
    // Lưu thông tin trước để backend có dữ liệu cập nhật
    const saved = await saveBookingInfo(true);
    if (!saved) return;

    const ok = await fetchPreviewBlob(buildCurrentOverrides(), { silent: false });
    if (ok) {
      message.success("Đã cập nhật bản xem trước hợp đồng!");
      if (previewSectionRef.current) {
        previewSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  };

  // Xây dựng danh sách các trường vừa thay đổi (dùng cho email cập nhật đơn CONFIRMED)
  const buildOrderChangesSummary = useCallback(
    (snapshot, values) => {
      if (!snapshot) return [];
      const changes = [];
      const oldDate = snapshot.start_time ? dayjs(snapshot.start_time).format("DD/MM/YYYY") : "";
      const newDate = values.shoot_date ? values.shoot_date.format("DD/MM/YYYY") : "";
      if (oldDate !== newDate) {
        changes.push({ label: "Ngày chụp", before: oldDate || "Chưa có", after: newDate || "Chưa có" });
      }

      const oldSession = formatCustomerSessionLabel(snapshot);
      const sessionKey = values.shooting_session || "";
      const startStr = values.custom_start_time ? values.custom_start_time.format("HH:mm") : null;
      const endStr = values.custom_end_time ? values.custom_end_time.format("HH:mm") : null;
      let newSession = sessionKey ? (SESSION_LABELS[sessionKey] || sessionKey) : "Studio sẽ liên hệ để tư vấn và chốt buổi/giờ";
      if (sessionKey && (values.use_custom_time_on_contract || sessionKey === "CUSTOM") && startStr && endStr) {
        const shortName = SESSION_SHORT_NAMES[sessionKey];
        newSession = shortName && sessionKey !== "CUSTOM"
          ? `${shortName} (${startStr} – ${endStr})`
          : `Khung giờ riêng (${startStr} – ${endStr})`;
      }
      if (oldSession.replace(/[-–]/g, "-") !== newSession.replace(/[-–]/g, "-")) {
        changes.push({ label: "Buổi / Giờ chụp", before: oldSession, after: newSession });
      }

      const oldLocation = String(snapshot.location || "").trim();
      const newLocation = values.shooting_type === "STUDIO"
        ? "Cao Hiển Studio"
        : String(values.location || "").trim();
      if (oldLocation !== newLocation) {
        changes.push({ label: "Địa điểm", before: oldLocation || "Chưa có", after: newLocation || "Chưa có" });
      }

      const oldMainNames = (snapshot.original_service_ids?.length
        ? snapshot.original_service_ids
        : snapshot.service_id ? [snapshot.service_id] : []
      ).map((s) => (typeof s === "object" ? s?.name : "")).filter(Boolean);
      const oldAddonNames = getBookingAddons(snapshot).map((s) => (typeof s === "object" ? s?.name : "")).filter(Boolean);
      const oldServicesText = [...oldMainNames, ...oldAddonNames.map((n) => `+ ${n}`)].join(", ");

      const newMainNames = (values.service_ids || [])
        .map((svcId) => servicesList.find((s) => String(s._id) === String(svcId))?.name)
        .filter(Boolean);
      const newAddonNames = (values.extra_service_ids || [])
        .map((svcId) => servicesList.find((s) => String(s._id) === String(svcId))?.name)
        .filter(Boolean);
      const newServicesText = [...newMainNames, ...newAddonNames.map((n) => `+ ${n}`)].join(", ");
      if (oldServicesText && newServicesText && oldServicesText !== newServicesText) {
        changes.push({ label: "Gói dịch vụ", before: oldServicesText, after: newServicesText });
      }

      const oldSurcharge = Number(snapshot.travel_surcharge_amount || 0);
      const newSurcharge = values.shooting_type === "STUDIO" ? 0 : Number(values.travel_surcharge_amount || 0);
      if (oldSurcharge !== newSurcharge) {
        changes.push({
          label: "Phụ thu di chuyển",
          before: `${oldSurcharge.toLocaleString("vi-VN")}đ`,
          after: `${newSurcharge.toLocaleString("vi-VN")}đ`,
        });
      }

      const oldTotal = Number(snapshot.total_amount || 0);
      const newTotal = Number(values.total_amount || 0);
      if (oldTotal !== newTotal) {
        changes.push({
          label: "Tổng giá trị",
          before: `${oldTotal.toLocaleString("vi-VN")}đ`,
          after: `${newTotal.toLocaleString("vi-VN")}đ`,
        });
      }

      const oldContractNote = String(snapshot.contract_note || "").trim();
      const newContractNote = String(values.contract_note || "").trim();
      if (oldContractNote !== newContractNote) {
        changes.push({
          label: "Điều khoản hợp đồng",
          before: oldContractNote || "Không có",
          after: newContractNote || "Không có",
        });
      }

      return changes;
    },
    [servicesList]
  );

  // 5. Tạo hợp đồng chính thức + link/QR (hoặc gửi mail cập nhật hợp đồng mới cho đơn CONFIRMED)
  const handleCreateContract = async () => {
    const formValuesBeforeSave = form.getFieldsValue(true);
    const changesSummary =
      booking?.status === "CONFIRMED"
        ? buildOrderChangesSummary(lastSentSnapshotRef.current || booking, formValuesBeforeSave)
        : [];

    const saved = await saveBookingInfo(true);
    if (!saved) return;

    setCreatingContract(true);
    try {
      const overrides = buildCurrentOverrides();
      const genRes = await axios.post(
        `${API_URL}/bookings/${id}/generate-contract-pdf`,
        overrides,
        { headers: { Authorization: `Bearer ${getToken()}` } }
      );

      const sendRes = await axios.post(
        `${API_URL}/bookings/${id}/send-contract`,
        {
          contract_file_url: genRes.data.contract_file_url || genRes.data.pdf_url,
          contract_original_name: genRes.data.contract_original_name,
          ...(changesSummary.length > 0 ? { changes: changesSummary } : {}),
        },
        { headers: { Authorization: `Bearer ${getToken()}` } }
      );

      const contractToken = sendRes.data?.booking?.contract_token;
      const resolvedPdfApiUrl = contractToken
        ? `${API_URL}/bookings/contract/${id}/pdf?token=${encodeURIComponent(contractToken)}&v=${Date.now()}`
        : sendRes.data.pdf_url;

      const updatedBookingState = {
        ...booking,
        ...(sendRes.data.booking || {}),
        status: sendRes.data.booking?.status || (booking?.status === "CONFIRMED" ? "CONFIRMED" : "WAITING_PAYMENT"),
        contract_file_url: sendRes.data.booking?.contract_file_url || genRes.data.contract_file_url,
        contract_token: contractToken || booking?.contract_token,
      };

      setContractResult({
        ...sendRes.data,
        pdf_url: resolvedPdfApiUrl,
        isConfirmedUpdate: updatedBookingState.status === "CONFIRMED",
      });
      setBooking(updatedBookingState);
      lastSentSnapshotRef.current = updatedBookingState;

      // Đồng bộ ngay khung Xem trước PDF ở dưới trang với đúng file hợp đồng vừa tạo
      if (contractToken) {
        try {
          const pdfBlobRes = await axios.get(resolvedPdfApiUrl, { responseType: "blob" });
          const nextUrl = URL.createObjectURL(new Blob([pdfBlobRes.data], { type: "application/pdf" }));
          setPreviewUrl((prev) => {
            if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
            return nextUrl;
          });
        } catch {
          await fetchPreviewBlob(overrides, { silent: true });
        }
      } else {
        await fetchPreviewBlob(overrides, { silent: true });
      }

      setContractSuccessModalOpen(true);
      const emailInfo = sendRes.data?.email_notification;
      if (updatedBookingState.status === "CONFIRMED") {
        if (emailInfo?.sent) {
          message.success(`Đã cập nhật đơn, hợp đồng mới và gửi email thông báo tới ${emailInfo.recipient}!`);
        } else {
          message.success("Đã cập nhật đơn và phát hành lại hợp đồng PDF mới.");
        }
      } else if (emailInfo?.sent) {
        message.success(`Đã tạo hợp đồng, mã QR và gửi email tới ${emailInfo.recipient}!`);
      } else {
        message.success("Đơn đã được lưu, hợp đồng và mã QR đã được tạo.");
      }
    } catch (err) {
      console.error("Lỗi tạo hợp đồng:", err);
      message.error(err.response?.data?.message || "Không thể tạo hợp đồng.");
    } finally {
      setCreatingContract(false);
    }
  };

  const addonOptions = getAddonServicesForMain(servicesList, selectedMainService || []).map((s) => ({
    value: s._id,
    label: `${s.name}${s.is_active === false ? " (Đã ẩn)" : ""} — ${Number(s.base_price || 0).toLocaleString("vi-VN")}đ`,
  }));

  const orderCode = formatBookingCode(booking || id);
  const currentStatus = booking?.status || "REQUESTED";

  // Xử lý khi admin bấm nút quay lại hoặc rời trang
  const handleBack = () => {
    if (isDirty) {
      setLeaveModalOpen(true);
    } else {
      navigate("/admin/orders");
    }
  };

  const handleConfirmLeave = () => {
    setIsDirty(false);
    setLeaveModalOpen(false);
    navigate("/admin/orders");
  };

  return (
    <div className="admin-order-detail-page">
      <Spin spinning={loading}>
        {/* Top bar điều hướng */}
        <div className="order-detail-header" style={{ marginBottom: 16 }}>
          <Tooltip title="Quay lại danh sách đơn">
            <Button
              icon={<ArrowLeftOutlined />}
              onClick={handleBack}
              size="large"
              className="back-btn"
            />
          </Tooltip>
        </div>

        {/* Khối Form thông tin đơn hàng */}
        <Card
          bordered={false}
          className="order-form-card"
          title={
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 16, fontWeight: 700 }}>Chi tiết đơn đặt lịch</span>
                <Text code className="order-code-badge">#{orderCode}</Text>
                {booking && (() => {
                  const cfg = getStatusConfig(currentStatus);
                  const phase = getBookingSchedulePhase(booking);
                  return (
                    <>
                      <Tag color={cfg.color} style={{ margin: 0, fontWeight: 600 }}>
                        {cfg.text}
                      </Tag>
                      {phase && (
                        <Tag color={phase.color} style={{ margin: 0, fontWeight: 500 }}>
                          {phase.text}
                        </Tag>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          }
        >
          <Spin spinning={servicesLoading}>
            <Form form={form} layout="vertical" onValuesChange={() => setIsDirty(true)}>
              {/* THÔNG TIN KHÁCH HÀNG */}
              <Divider orientation="left" className="form-divider">
                1. Thông tin khách hàng
              </Divider>
              <Row gutter={16}>
                <Col xs={24} md={8}>
                  <Form.Item
                    label="Họ và tên"
                    name="customer_full_name"
                    rules={[{ required: true, message: "Vui lòng nhập họ và tên" }]}
                  >
                    <Input
                      prefix={<UserOutlined style={{ color: "#BFA16A" }} />}
                      placeholder="Nguyễn Văn A"
                      size="large"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    label="Số điện thoại"
                    name="customer_phone"
                    rules={[
                      { required: true, message: "Vui lòng nhập số điện thoại" },
                      { pattern: /^[0-9+() -]{8,15}$/, message: "Số điện thoại không hợp lệ" },
                    ]}
                  >
                    <Input
                      prefix={<PhoneOutlined style={{ color: "#BFA16A" }} />}
                      placeholder="0912 345 678"
                      size="large"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    label={
                      <span>
                        Email{" "}
                        <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                          (tùy chọn)
                        </Text>
                      </span>
                    }
                    name="customer_email"
                    rules={[
                      { type: "email", message: "Email không đúng định dạng" },
                    ]}
                  >
                    <Input
                      prefix={<MailOutlined style={{ color: "#BFA16A" }} />}
                      placeholder="khachhang@gmail.com"
                      size="large"
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* DỊCH VỤ */}
              <Divider orientation="left" className="form-divider">
                2. Dịch vụ & Gói chụp
              </Divider>
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item
                    label="Gói chụp chính"
                    name="service_ids"
                    rules={[{ required: true, message: "Vui lòng chọn ít nhất 1 gói chụp chính" }]}
                  >
                    <Select
                      mode="multiple"
                      showSearch
                      optionFilterProp="label"
                      placeholder="Chọn gói chụp chính..."
                      onChange={handleMainServiceChange}
                      options={servicesList
                        .filter((service) => {
                          const name = (service.name || "").toLocaleLowerCase("vi");
                          const alreadySelected = (selectedMainService || [])
                            .map(String)
                            .includes(String(service._id));
                          const isMainCandidate =
                            service.category !== "PRINT" &&
                            service.allow_addon !== true &&
                            !name.includes("gói lẻ lễ tối") &&
                            !name.includes("gói thêm flycam");
                          return alreadySelected || isMainCandidate;
                        })
                        .map((s) => ({
                          value: s._id,
                          label: `${s.name} — ${Number(s.base_price || 0).toLocaleString("vi-VN")}đ`,
                        }))}
                      size="large"
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item label="Gói đi kèm (Add-on)" name="extra_service_ids">
                    <Select
                      mode="multiple"
                      showSearch
                      optionFilterProp="label"
                      placeholder="Chọn các gói đi kèm (tùy chọn)..."
                      onChange={handleAddonServicesChange}
                      options={addonOptions}
                      size="large"
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* THỜI GIAN & ĐỊA ĐIỂM */}
              <Divider orientation="left" className="form-divider">
                3. Thời gian & Địa điểm chụp
              </Divider>
              <Row gutter={16}>
                <Col xs={24} md={6}>
                  <Form.Item
                    label="Ngày chụp"
                    name="shoot_date"
                    rules={[{ required: true, message: "Vui lòng chọn ngày chụp" }]}
                  >
                    <DatePicker format="DD/MM/YYYY" style={{ width: "100%" }} size="large" />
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
                    rules={[{ required: true, message: "Chọn buổi chụp" }]}
                  >
                    <Select
                      size="large"
                      placeholder="Chọn buổi chụp sau khi tư vấn..."
                      onChange={(newSession) => {
                        const def = SESSION_DEFAULT_HOURS[newSession] || SESSION_DEFAULT_HOURS.MORNING;
                        form.setFieldsValue({
                          custom_start_time: dayjs(def.start, "HH:mm"),
                          custom_end_time: dayjs(def.end, "HH:mm"),
                        });
                        setIsDirty(true);
                      }}
                      options={[
                        { value: "MORNING", label: "Sáng (08:00 - 12:00)" },
                        { value: "AFTERNOON", label: "Chiều (13:00 - 17:00)" },
                        { value: "EVENING", label: "Tối (17:30 - 21:30)" },
                        { value: "FULL_DAY", label: "Cả ngày (08:00 - 17:00)" },
                        { value: "CUSTOM", label: "Khung giờ tùy chỉnh" },
                      ]}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={6}>
                  <Form.Item
                    label={
                      <Space size={4}>
                        <span>Giờ Thời khóa biểu (Bắt đầu – Kết thúc)</span>
                        <Tooltip title="Có thể chỉnh giờ kết thúc dự kiến dài hơn (VD: cộng thêm thời gian đi lại ngoại cảnh TP.HCM) để quản lý trên Thời khóa biểu">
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

              <Row gutter={16} align="middle" style={{ marginBottom: 8 }}>
                <Col xs={24} md={14}>
                  <Form.Item
                    label="Ghi chú điều phối trên Thời khóa biểu (VD: cộng giờ di chuyển ngoại cảnh)"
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

              <Form.Item
                label={
                  <div className="location-label-wrapper">
                    <span>Địa điểm chụp</span>
                    {editShootingType === "OUTDOOR" && (
                      <Button
                        type="link"
                        size="small"
                        icon={<CarOutlined />}
                        loading={editLocationCalculating}
                        onClick={() => calculateAdminTravel(null, form.getFieldValue("location"))}
                        className="calc-travel-btn"
                      >
                        {editLocationCalculating ? "Đang tính..." : "Tính km & phụ thu tự động"}
                      </Button>
                    )}
                  </div>
                }
                name="location"
                rules={[{ required: true, message: "Vui lòng nhập địa điểm chụp" }]}
              >
                {editShootingType === "OUTDOOR" ? (
                  <AutoComplete
                    options={editLocationOptions}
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
                      suffix={editLocationSearching ? <LoadingOutlined style={{ color: "#BFA16A" }} /> : null}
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

              {editShootingType === "OUTDOOR" && editTravelDistanceKm !== null && (
                <div className="travel-distance-badge">
                  <span>
                    🚗 Cự ly đường bộ: <strong>{editTravelDistanceKm} km</strong> một chiều (từ Trung tâm TP. Bến Tre)
                  </span>
                  <Tag color="gold" style={{ margin: 0, fontWeight: 600 }}>
                    {getBandForDistance(editTravelDistanceKm)?.tierName || "Theo cự ly"}
                  </Tag>
                </div>
              )}

              {/* TÀI CHÍNH */}
              <Divider orientation="left" className="form-divider">
                4. Tài chính & Thanh toán cọc
              </Divider>
              <Row gutter={16}>
                <Col xs={24} md={8}>
                  <Form.Item
                    label={
                      <Space>
                        <span>Phụ thu di chuyển</span>
                        <Tooltip title="Tự động tính theo cự ly bộ hành OSRM. Bạn có thể điều chỉnh lại nếu cần.">
                          <InfoCircleOutlined style={{ color: "#BFA16A", fontSize: 13 }} />
                        </Tooltip>
                      </Space>
                    }
                    name="travel_surcharge_amount"
                    extra={
                      editShootingType === "OUTDOOR" && editTravelDistanceKm !== null ? (
                        <span style={{ fontSize: 11, color: "#888" }}>
                          💡 Đã tính cho {editTravelDistanceKm} km.
                        </span>
                      ) : editShootingType === "STUDIO" ? (
                        <span style={{ fontSize: 11, color: "#888" }}>
                          🏠 Chụp Studio: Miễn phụ thu di chuyển (0đ)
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
                      disabled={editShootingType === "STUDIO"}
                      formatter={(v) => (v != null && v !== "" ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "")}
                      parser={(v) => (v ? v.replace(/\D/g, "") : "")}
                      onChange={handleTravelSurchargeChange}
                    />
                  </Form.Item>
                </Col>

                <Form.Item name="deposit_percent" hidden>
                  <InputNumber />
                </Form.Item>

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
                      formatter={(v) => (v != null && v !== "" ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "")}
                      parser={(v) => (v ? v.replace(/\D/g, "") : "")}
                      onChange={handleTotalAmountChange}
                    />
                  </Form.Item>
                </Col>

                <Col xs={24} md={8}>
                  <Form.Item
                    label={`Tiền cọc quy định (${editDepositPercent}%)`}
                    name="deposit_amount"
                    extra={
                      isConfirmedOrder ? (
                        <span style={{ fontSize: 11, color: "#389e0d" }}>
                          ✓ Đơn đã nhận cọc — tự động giữ nguyên khoản cọc đã thanh toán khi sửa dịch vụ/phụ thu.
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
                      formatter={(v) => (v != null && v !== "" ? `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "")}
                      parser={(v) => (v ? v.replace(/\D/g, "") : "")}
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* GHI CHÚ */}
              <Divider orientation="left" className="form-divider">
                5. Hợp đồng và Ghi chú
              </Divider>
              <Form.Item
                label="Mẫu hợp đồng"
                name="contract_type"
                rules={[{ required: true, message: "Vui lòng chọn loại hợp đồng." }]}
              >
                <Select
                  size="large"
                  placeholder="Chọn mẫu dùng để tạo PDF"
                  options={contractTypeOptions.map((option) => ({
                    value: option.contract_type,
                    label: `${option.display_name || option.original_name} · ${String(option.file_type || "xlsx").toUpperCase()}${option.is_fallback ? " · Mặc định" : ""}`,
                  }))}
                />
              </Form.Item>
              <Row gutter={16}>
                <Col xs={24} md={12}>
                  <Form.Item label="Ghi chú đơn hàng (nội bộ / yêu cầu khách)" name="note">
                    <Input.TextArea rows={3} placeholder="Ghi chú nội bộ, dặn dò thợ chụp..." />
                  </Form.Item>
                </Col>
                <Col xs={24} md={12}>
                  <Form.Item
                    label={
                      <Space size={8} wrap>
                        <span>Ghi chú / Điều khoản bổ sung hiển thị trên Hợp đồng</span>
                        {String(editNoteValue || "").trim() && (
                          <Button
                            type="link"
                            size="small"
                            style={{ padding: 0, height: "auto", fontSize: 12, color: "#BFA16A", fontWeight: 600 }}
                            onClick={() => {
                              const currentContractNote = String(form.getFieldValue("contract_note") || "").trim();
                              const trimmedOrderNote = String(editNoteValue || "").trim();
                              const nextValue = currentContractNote
                                ? (currentContractNote.includes(trimmedOrderNote)
                                  ? currentContractNote
                                  : `${currentContractNote}\n${trimmedOrderNote}`)
                                : trimmedOrderNote;
                              form.setFieldsValue({ contract_note: nextValue });
                              setIsDirty(true);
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
                    <Input.TextArea
                      rows={3}
                      placeholder="Các điều khoản cam kết đặc biệt in vào hợp đồng (nếu có)..."
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* Hàng nút hành động của form */}
              <div className="form-actions-bar">
                <Button
                  size="large"
                  icon={<SaveOutlined />}
                  onClick={() => saveBookingInfo(false)}
                  loading={savingInfo}
                  disabled={!isDirty || savingInfo}
                  className="save-info-btn"
                >
                  Lưu thay đổi
                </Button>
                <Button
                  size="large"
                  type="primary"
                  icon={<SaveOutlined />}
                  onClick={handleCreateContract}
                  loading={creatingContract}
                  className="preview-btn"
                >
                  {currentStatus === "CONFIRMED"
                    ? "Lưu & Gửi mail cập nhật hợp đồng"
                    : ["WAITING_PAYMENT", "CONTRACT_SENT"].includes(currentStatus)
                      ? "Cập nhật & Gửi lại hợp đồng"
                      : "Tạo đơn & Gửi hợp đồng"}
                </Button>
              </div>
            </Form>
          </Spin>
        </Card>

        {/* Khối Xem trước hợp đồng PDF bên dưới */}
        <div ref={previewSectionRef} className="preview-container">
          <Card
            bordered={false}
            className="preview-card"
            title={
              <div className="preview-header-bar">
                <div className="preview-header-left">
                  <FilePdfOutlined style={{ color: "#BFA16A", fontSize: 20 }} />
                  <span style={{ fontWeight: 700, fontSize: 16 }}>Xem trước Hợp đồng (Live PDF)</span>
                </div>
                <Space wrap>
                  <Button
                    icon={<EyeOutlined />}
                    onClick={handlePreviewPdf}
                    loading={previewing}
                    style={{ borderColor: "#BFA16A", color: "#8B7045" }}
                  >
                    Cập nhật xem trước
                  </Button>
                </Space>
              </div>
            }
          >
            <div className="pdf-viewer-frame">
              {previewing ? (
                <div className="pdf-placeholder">
                  <Spin size="large" tip="Đang biên tập và sinh file PDF xem trước..." />
                </div>
              ) : previewUrl ? (
                <iframe
                  title="PDF Preview Hợp đồng"
                  src={previewUrl}
                  className="pdf-iframe"
                />
              ) : (
                <div className="pdf-placeholder">
                  <FileDoneOutlined style={{ fontSize: 48, color: "#d9d9d9", marginBottom: 16 }} />
                  <p style={{ fontSize: 15, color: "#595959", fontWeight: 500 }}>
                    Chưa có bản xem trước hợp đồng
                  </p>
                  <p style={{ fontSize: 13, color: "#8c8c8c", maxWidth: 450, margin: "0 auto 16px" }}>
                    Bấm nút <strong>"Cập nhật xem trước"</strong> ở trên để hệ thống tự động điền các thông tin vào template và xuất PDF xem trước trực tiếp tại đây.
                  </p>
                  <Button
                    type="primary"
                    onClick={handlePreviewPdf}
                    style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
                  >
                    Xem trước hợp đồng
                  </Button>
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* Modal xác nhận tạo đơn thành công */}
        <Modal
          open={contractSuccessModalOpen}
          onCancel={() => setContractSuccessModalOpen(false)}
          footer={[
            <Button key="close" onClick={() => setContractSuccessModalOpen(false)}>
              Ở lại trang này
            </Button>,
            <Button
              key="timetable"
              icon={<CalendarOutlined />}
              style={{ borderColor: "#BFA16A", color: "#8B7045" }}
              onClick={() => {
                setContractSuccessModalOpen(false);
                setTimetableModalOpen(true);
              }}
            >
              Mở widget Thời khóa biểu chỉnh giờ
            </Button>,
            <Button
              key="back"
              type="primary"
              onClick={() => navigate("/admin/timetable")}
              style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
            >
              Về Thời khóa biểu
            </Button>,
          ]}
          centered
          width={560}
        >
          <div style={{ textAlign: "center", padding: "16px 8px 8px" }}>
            <CheckCircleOutlined style={{ fontSize: 52, color: "#52c41a", marginBottom: 12 }} />
            <Title level={4} style={{ marginBottom: 6 }}>
              {contractResult?.isConfirmedUpdate
                ? "Cập nhật đơn & Hợp đồng mới thành công!"
                : "Tạo đơn & Gửi hợp đồng thành công!"}
            </Title>
            <Text type="secondary" style={{ display: "block", marginBottom: 14 }}>
              Đơn đã được lưu, hợp đồng và mã QR đã được tạo. Trạng thái hiện tại:{" "}
              <strong>{getStatusConfig(booking?.status || "WAITING_PAYMENT").text}</strong>.
            </Text>

            {contractResult?.email_notification?.sent ? (
              <Alert
                type="success"
                showIcon
                style={{ textAlign: "left", marginBottom: 16 }}
                message={
                  contractResult?.isConfirmedUpdate
                    ? `Đã gửi email thông báo cập nhật đơn & hợp đồng mới tới ${contractResult.email_notification.recipient}`
                    : `Đã gửi email link & mã QR hợp đồng tới ${contractResult.email_notification.recipient}`
                }
              />
            ) : (
              <Alert
                type="warning"
                showIcon
                style={{ textAlign: "left", marginBottom: 16 }}
                message="Chưa gửi được email tự động (khách chưa có email hợp lệ)"
                description="Vui lòng sao chép Link hợp đồng hoặc gửi ảnh QR bên dưới trực tiếp cho khách qua Zalo."
              />
            )}

            {contractResult?.qr_code && (
              <div className="contract-result-qr-box">
                <img
                  src={contractResult.qr_code}
                  alt="QR Hợp đồng"
                  style={{ width: 180, height: 180, display: "block", objectFit: "contain", margin: "0 auto" }}
                />
                <div style={{ fontSize: 12, color: "#8c8c8c", marginTop: 8 }}>
                  Quét QR để xem và tra cứu hợp đồng trực tuyến
                </div>
              </div>
            )}

            <Descriptions bordered column={1} size="small" style={{ textAlign: "left", marginBottom: 16 }}>
              <Descriptions.Item label="Mã đơn">#{orderCode}</Descriptions.Item>
              <Descriptions.Item label="Link hợp đồng">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Input value={contractResult?.contract_link} readOnly size="small" />
                  <Tooltip title="Sao chép link">
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => {
                        navigator.clipboard.writeText(contractResult?.contract_link || "");
                        message.success("Đã sao chép link hợp đồng!");
                      }}
                    />
                  </Tooltip>
                </div>
              </Descriptions.Item>
            </Descriptions>

            <Space>
              {contractResult?.pdf_url && (
                <a href={contractResult.pdf_url} target="_blank" rel="noreferrer">
                  <Button icon={<FileDoneOutlined />}>Tải / Xem file PDF</Button>
                </a>
              )}
              {contractResult?.contract_link && (
                <a href={contractResult.contract_link} target="_blank" rel="noreferrer">
                  <Button style={{ borderColor: "#BFA16A", color: "#8B7045" }}>
                    Mở trang hợp đồng
                  </Button>
                </a>
              )}
            </Space>
          </div>
        </Modal>

        {/* Widget Thời khóa biểu nổi: bật/tắt khi đang sửa đơn, không che form */}
        <TimetableWidget
          open={timetableModalOpen}
          onOpenChange={setTimetableModalOpen}
          initialDate={form.getFieldValue("shoot_date")}
          highlightBookingId={id}
          onSelectSlot={({ date, session }) => {
            const defaults = {
              MORNING: ["08:00", "12:00"],
              AFTERNOON: ["13:00", "17:00"],
              EVENING: ["17:30", "21:30"],
              FULL_DAY: ["08:00", "17:00"],
            }[session];
            const values = { shoot_date: dayjs(date) };
            if (session && defaults) {
              values.shooting_session = session;
              values.custom_start_time = dayjs(defaults[0], "HH:mm");
              values.custom_end_time = dayjs(defaults[1], "HH:mm");
            }
            form.setFieldsValue(values);
            setIsDirty(true);
            message.success(
              `Đã chọn ${dayjs(date).format("DD/MM/YYYY")}${session ? ` · ${session === "MORNING" ? "Ca sáng" : session === "AFTERNOON" ? "Ca chiều" : "Ca tối"}` : ""} — nhớ bấm Lưu đơn`
            );
          }}
          onScheduleUpdated={(updatedBooking) => {
            if (updatedBooking && String(updatedBooking._id) === String(id)) {
              setBooking(updatedBooking);
              const sMoment = updatedBooking.start_time ? dayjs(updatedBooking.start_time) : null;
              const eMoment = updatedBooking.end_time ? dayjs(updatedBooking.end_time) : null;
              form.setFieldsValue({
                shoot_date: sMoment,
                shooting_session: updatedBooking.shooting_session || "MORNING",
                custom_start_time: sMoment ? dayjs(sMoment.format("HH:mm"), "HH:mm") : undefined,
                custom_end_time: eMoment ? dayjs(eMoment.format("HH:mm"), "HH:mm") : undefined,
                schedule_note: updatedBooking.schedule_note || "",
                use_custom_time_on_contract: Boolean(updatedBooking.use_custom_time_on_contract),
              });
              fetchPreviewBlob(buildCurrentOverrides(), { silent: true });
            }
          }}
        />

        {/* Modal Xác nhận rời trang khi có thay đổi chưa lưu */}
        <Modal
          open={leaveModalOpen}
          onCancel={() => setLeaveModalOpen(false)}
          title={
            <span style={{ fontSize: 16, fontWeight: 700 }}>
              <ExclamationCircleFilled style={{ color: "#faad14", marginRight: 8, fontSize: 18 }} />
              Có thay đổi chưa được lưu
            </span>
          }
          footer={[
            <Button key="stay" onClick={() => setLeaveModalOpen(false)}>
              Ở lại chỉnh sửa
            </Button>,
            <Button key="leave" danger type="primary" onClick={handleConfirmLeave}>
              Rời khỏi trang
            </Button>,
          ]}
          centered
          width={440}
        >
          <p style={{ margin: "16px 0 8px", color: "#595959", fontSize: 14 }}>
            Bạn vừa chỉnh sửa thông tin đơn hàng nhưng chưa bấm <strong>"Lưu thay đổi"</strong>. Nếu rời khỏi trang bây giờ, mọi thay đổi sẽ bị mất.
          </p>
        </Modal>
      </Spin>
    </div>
  );
}

