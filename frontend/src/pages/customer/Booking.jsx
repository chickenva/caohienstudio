/**
 * Booking.jsx
 * Trang đặt lịch chụp: chọn dịch vụ, ngày dự kiến và địa điểm.
 */
import React, { useState, useEffect, useRef } from "react";
import {
  Form,
  Row,
  Col,
  Select,
  AutoComplete,
  Input,
  Button,
  message,
  Result,
  Checkbox,
  Card,
  Switch,
  Tag,
  Tooltip,
} from "antd";
import {
  EnvironmentOutlined,
  DashboardOutlined,
  LeftOutlined,
  RightOutlined,
  CalendarOutlined,
  CloudOutlined,
  PlusOutlined,
  InfoCircleOutlined,
} from "@ant-design/icons";
import { useLocation, useNavigate } from "react-router-dom";
import axios from "axios";
import dayjs from "dayjs";
import "../../Home.css";
import {
  SHOOTING_LOCATION_TIERS,
  FORECAST_LOCATIONS,
  DEFAULT_STUDIO_LOCATION,
  getReferenceTravelEstimate,
} from "../../utils/shootingLocations";
import { getLunarInfo } from "../../utils/lunarSolar";

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#BFA16A";
const readSessionJson = (key) => {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "null");
  } catch {
    return null;
  }
};

const normalizeGeoText = (value = "") => String(value)
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/đ/gi, "d")
  .toLocaleLowerCase("vi")
  .trim();

const normalizeCoordinates = (coordinates) => {
  const lat = Number(coordinates?.lat);
  const lon = Number(coordinates?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
};

const matchesSelectedRegion = (properties = {}, city) => {
  const regionTerms = [city?.regionName, city?.weatherName]
    .map(normalizeGeoText)
    .filter((term) => term.length > 2);
  const regionFields = [
    properties.state,
    properties.state_district,
    properties.city,
    properties.county,
    properties.district,
    properties.locality,
    properties.municipality,
  ].map(normalizeGeoText).filter(Boolean);

  return regionTerms.some((term) => regionFields.some((field) => field === term || field.includes(term) || term.includes(field)));
};

// Màn khách hàng chọn dịch vụ, hình thức chụp và ngày dự kiến.
const Booking = () => {
  const [form] = Form.useForm();
  const location = useLocation();
  const navigate = useNavigate();


  const [mainServices, setMainServices] = useState([]);

  const serviceId = Form.useWatch("serviceId", form);

  // States cho Lịch thông minh và Thời tiết
  const [currentCalendarMonth, setCurrentCalendarMonth] = useState(dayjs());
  const [selectedDate, setSelectedDate] = useState(null);
  const [shootingType, setShootingType] = useState(null); // "STUDIO" | "OUTDOOR"
  const [weatherForecast, setWeatherForecast] = useState({});
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [isRangeMode, setIsRangeMode] = useState(false);
  const [rangeStartDate, setRangeStartDate] = useState(null);
  const [rangeEndDate, setRangeEndDate] = useState(null);
  const [travelEstimate, setTravelEstimate] = useState(() => getReferenceTravelEstimate(DEFAULT_STUDIO_LOCATION));
  const defaultCity = DEFAULT_STUDIO_LOCATION;
  const [selectedWeatherCity, setSelectedWeatherCity] = useState(defaultCity);
  const [selectedLocationCoordinates, setSelectedLocationCoordinates] = useState(null);
  const [geocodedLocationLabel, setGeocodedLocationLabel] = useState("");
  const [addressOptions, setAddressOptions] = useState([]);
  const [addressSearching, setAddressSearching] = useState(false);
  const [travelEstimateLoading, setTravelEstimateLoading] = useState(false);
  const addressSearchTimeoutRef = useRef(null);
  const addressRequestIdRef = useRef(0);
  const travelEstimateRequestIdRef = useRef(0);

  const clearLocationSearch = () => {
    if (addressSearchTimeoutRef.current) {
      clearTimeout(addressSearchTimeoutRef.current);
      addressSearchTimeoutRef.current = null;
    }
    addressRequestIdRef.current += 1;
    setAddressOptions([]);
    setAddressSearching(false);
  };

  // Reset ngày và địa điểm đã chọn khi khách đổi hình thức chụp.
  const handleShootingTypeChange = (type) => {
    setShootingType(type);
    setSelectedDate(null);
    clearLocationSearch();
    setSelectedLocationCoordinates(null);
    setGeocodedLocationLabel("");
    form.setFieldsValue({ location: type === "STUDIO" ? "Cao Hiển Studio" : undefined });
    if (type === "STUDIO") {
      setSelectedWeatherCity(DEFAULT_STUDIO_LOCATION);
    }
  };

  const handleAddressSearch = (searchText) => {
    const trimmedSearch = String(searchText || "").trim();
    if (addressSearchTimeoutRef.current) {
      clearTimeout(addressSearchTimeoutRef.current);
      addressSearchTimeoutRef.current = null;
    }
    const requestId = ++addressRequestIdRef.current;
    if (trimmedSearch.length < 3 || !selectedWeatherCity) {
      setAddressOptions([]);
      setAddressSearching(false);
      return;
    }

    setAddressSearching(true);
    addressSearchTimeoutRef.current = setTimeout(async () => {
      try {
        const regionName = selectedWeatherCity.regionName || selectedWeatherCity.name;
        const query = encodeURIComponent(`${trimmedSearch}, ${regionName}, Vietnam`);
        const url = `https://photon.komoot.io/api/?q=${query}&limit=30&lang=default&bbox=102.14,8.56,109.46,23.39`;
        const response = await axios.get(url);
        if (requestId !== addressRequestIdRef.current) return;

        const features = Array.isArray(response.data?.features) ? response.data.features : [];
        const suggestions = features
          .filter((feature) => feature.properties?.countrycode === "VN")
          .filter((feature) => matchesSelectedRegion(feature.properties, selectedWeatherCity))
          .map((feature, index) => {
            const properties = feature.properties || {};
            const parts = [
              properties.name,
              properties.street,
              properties.district,
              properties.city,
              properties.state,
            ].filter(Boolean);
            const uniqueParts = parts.filter((part, partIndex) =>
              parts.findIndex((candidate) => normalizeGeoText(candidate) === normalizeGeoText(part)) === partIndex
            );
            const label = uniqueParts.join(", ");
            const point = feature.geometry?.coordinates;
            const coordinates = Array.isArray(point) ? normalizeCoordinates({ lon: point[0], lat: point[1] }) : null;
            return label && coordinates ? {
              value: label,
              label,
              key: `${label}-${index}`,
              coordinates,
            } : null;
          })
          .filter(Boolean);
        setAddressOptions(suggestions);
      } catch (error) {
        if (requestId === addressRequestIdRef.current) {
          console.error("Lỗi tìm kiếm địa điểm:", error);
          setAddressOptions([]);
        }
      } finally {
        if (requestId === addressRequestIdRef.current) setAddressSearching(false);
      }
    }, 400);
  };

  // Hủy kết quả tìm kiếm cũ khi rời trang.
  useEffect(() => () => {
    if (addressSearchTimeoutRef.current) clearTimeout(addressSearchTimeoutRef.current);
    addressRequestIdRef.current += 1;
    travelEstimateRequestIdRef.current += 1;
  }, []);

  // Tính lại phụ thu theo tọa độ địa điểm được chọn; nếu khách chỉ nhập chữ,
  // dùng mốc trung tâm của khu vực để hiển thị dự tính.
  useEffect(() => {
    const requestId = ++travelEstimateRequestIdRef.current;
    let active = true;
    if (shootingType !== "OUTDOOR") {
      setTravelEstimate({
        destinationId: selectedWeatherCity?.id || "",
        distanceKm: null,
        surchargeAmount: 0,
        surchargeText: "Không áp dụng",
        requiresQuote: false,
        source: "NOT_APPLICABLE",
      });
      setTravelEstimateLoading(false);
      return undefined;
    }

    if (!selectedLocationCoordinates) {
      setTravelEstimate(getReferenceTravelEstimate(selectedWeatherCity));
      setTravelEstimateLoading(false);
      return () => { active = false; };
    }

    setTravelEstimateLoading(true);
    axios.post(`${API_URL}/bookings/travel-estimate`, {
      destination_id: selectedWeatherCity?.id,
      destination_coordinates: selectedLocationCoordinates,
      has_custom_location: true,
    }).then((response) => {
      if (active && requestId === travelEstimateRequestIdRef.current) setTravelEstimate(response.data);
    }).catch((error) => {
      if (!active || requestId !== travelEstimateRequestIdRef.current) return;
      console.error("Lỗi tính phụ thu theo địa điểm:", error);
      setTravelEstimate({
        destinationId: selectedWeatherCity?.id || "",
        distanceKm: null,
        surchargeAmount: 0,
        surchargeText: "Studio xác nhận",
        requiresQuote: true,
        source: "MANUAL_REVIEW",
        reason: "Chưa tính được tuyến tự động; studio sẽ xác nhận phụ thu.",
      });
    }).finally(() => {
      if (active && requestId === travelEstimateRequestIdRef.current) setTravelEstimateLoading(false);
    });

    return () => { active = false; };
  }, [shootingType, selectedWeatherCity, selectedLocationCoordinates]);

  // States lưu danh sách ngày lễ và ngày nghỉ studio từ backend
  const [holidays, setHolidays] = useState([]);
  // States lưu lịch bận ẩn danh (Hybrid Smart Sync từ Thời khóa biểu Admin)
  const [publicScheduleDays, setPublicScheduleDays] = useState({});

  useEffect(() => {
    const fetchHolidays = async () => {
      try {
        const res = await axios.get(`${API_URL}/holidays`, {
          params: { is_active: "true" },
        });
        setHolidays(res.data?.holidays || []);
      } catch (err) {
        console.error("Lỗi lấy danh sách ngày lễ:", err);
      }
    };
    fetchHolidays();
  }, []);

  // Fetch lịch hoạt động ẩn danh của Studio theo tháng hiển thị
  useEffect(() => {
    let active = true;
    const fetchPublicSchedule = async () => {
      try {
        const monthKey = currentCalendarMonth.format("YYYY-MM");
        const res = await axios.get(`${API_URL}/bookings/public-schedule`, {
          params: { month: monthKey },
        });
        if (active) {
          setPublicScheduleDays(res.data?.days || {});
        }
      } catch (err) {
        console.error("Lỗi lấy lịch hoạt động studio:", err);
      }
    };
    fetchPublicSchedule();
    return () => {
      active = false;
    };
  }, [currentCalendarMonth]);

  // Trạng thái từng ca (Sáng / Chiều / Tối) của một ngày theo lịch ẩn danh của Studio
  const getCustomerSessionStatuses = (daySchedule) => {
    const slots = daySchedule?.slots || [];
    const toMins = (str) => {
      if (!str || !str.includes(":")) return 0;
      const [h, m] = str.split(":").map(Number);
      return h * 60 + m;
    };
    const toLabel = (mins) =>
      `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
    const sessions = [
      { key: "MORNING", label: "Sáng", start: 8 * 60, end: 12 * 60, range: "08:00 – 12:00" },
      { key: "AFTERNOON", label: "Chiều", start: 13 * 60, end: 17 * 60, range: "13:00 – 17:00" },
      { key: "EVENING", label: "Tối", start: 17 * 60 + 30, end: 21 * 60 + 30, range: "17:30 – 21:30" },
    ];
    const getSlotStart = (sl) => sl?.start_time_label || sl?.startTime || "";
    const getSlotEnd = (sl) => sl?.end_time_label || sl?.endTime || "";
    return sessions.map((session) => {
      const blockers = slots.filter(
        (sl) => toMins(getSlotStart(sl)) < session.end && toMins(getSlotEnd(sl)) > session.start
      );
      if (blockers.length === 0) return { ...session, state: "free" };
      const maxEnd = Math.max(...blockers.map((sl) => toMins(getSlotEnd(sl))));
      const minStart = Math.min(...blockers.map((sl) => toMins(getSlotStart(sl))));
      if (minStart <= session.start + 30 && maxEnd <= session.end - 90) {
        return { ...session, state: "partial", freeAfter: toLabel(maxEnd) };
      }
      return { ...session, state: "busy" };
    });
  };

  /**
   * Helper tra cứu ngày đặc biệt: Ngày lễ quốc gia, Ngày nghỉ/sự kiện studio, và Âm lịch
   */
  const getSpecialDayInfo = (cellDate) => {
    if (!cellDate) return null;
    const dateStr = cellDate.format("YYYY-MM-DD");
    const monthDayStr = cellDate.format("MM-DD");

    // 1. So khớp ngày lễ cấu hình từ DB
    const holiday = holidays.find((h) => {
      if (h.is_recurring_yearly) {
        const hStart = (h.start_date || "").slice(5);
        const hEnd = (h.end_date || "").slice(5);
        return monthDayStr >= hStart && monthDayStr <= hEnd;
      }
      return dateStr >= h.start_date && dateStr <= h.end_date;
    });

    // 2. Tra cứu ngày Âm lịch
    const lunar = getLunarInfo(cellDate);

    const isNational = holiday?.type === "NATIONAL";
    const isStudio = holiday?.type === "STUDIO";
    const isClosed = holiday?.is_closed === true;

    return {
      holiday,
      lunar,
      isNational,
      isStudio,
      isClosed,
      name: holiday?.name || lunar?.holidayName,
      color:
        holiday?.color ||
        (isNational ? "#cf1322" : isStudio ? "#722ed1" : null),
      surchargeNote: holiday?.surcharge_note,
    };
  };

  const WEEKDAYS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  const MONTH_NAMES = [
    "Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6",
    "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12"
  ];

  // Helper dịch mã thời tiết WMO
  // Dịch mã thời tiết WMO thành nội dung tư vấn dễ hiểu.
  const getWeatherDetails = (code) => {
    switch (code) {
      case 0:
        return { label: "Trời quang", icon: "☀️", color: "#fa8c16", advice: "Nắng rực rỡ! Hoàn hảo cho các buổi chụp ngoại cảnh, bình minh hoặc hoàng hôn. Nên đem theo kem chống nắng, ô che nắng và kính mát." };
      case 1:
      case 2:
        return { label: "Ít mây / Nắng nhẹ", icon: "🌤️", color: "#faad14", advice: "Nắng nhẹ xen kẽ mây. Ánh sáng tự nhiên cực đẹp, bóng đổ nhẹ không quá gắt, rất thích hợp chụp chân dung ngoài trời." };
      case 3:
        return { label: "Nhiều mây / Âm u", icon: "☁️", color: "#8c8c8c", advice: "Mây che phủ. Ánh sáng tản đều hoàn hảo cho chụp chân dung ngoại cảnh vì không sợ cháy sáng hay bóng đổ sâu trên khuôn mặt." };
      case 45:
      case 48:
        return { label: "Sương mù", icon: "🌫️", color: "#bfbfbf", advice: "Có sương mù. Thích hợp chụp các concept thơ mộng, ma mị tại Đà Lạt/Sa Pa. Cần mang thiết bị chống ẩm ẩm cho ống kính." };
      case 51:
      case 53:
      case 55:
        return { label: "Mưa phùn nhẹ", icon: "🌧️", color: "#1890ff", advice: "Mưa phùn. Có thể dùng ô trong suốt làm đạo cụ chụp ảnh mưa lãng mạn, hoặc chuyển hướng chụp trong Studio để giữ an toàn." };
      case 61:
      case 63:
      case 65:
        return { label: "Mưa vừa / Mưa to", icon: "🌧️", color: "#096dd9", advice: "Mưa to! Khuyến nghị đặt lịch chụp hoàn toàn trong Studio Cao Hiển để bảo vệ sức khỏe và máy ảnh, hoặc dời lịch chụp ngoại cảnh." };
      case 80:
      case 81:
      case 82:
        return { label: "Mưa rào nhẹ", icon: "🌦️", color: "#36cfc9", advice: "Mưa rào ngắn. Có thể chụp khoảnh khắc sau mưa với mặt đường ướt phản chiếu cực nghệ thuật, chuẩn bị sẵn khăn lau nước." };
      case 95:
      case 96:
      case 99:
        return { label: "Dông sét mạnh", icon: "⛈️", color: "#ff4d4f", advice: "CẢNH BÁO: Dông sét nguy hiểm! Tuyệt đối không đứng ngoài trời. Hãy liên hệ Studio đổi ngày hoặc chọn chụp trong nhà." };
      default:
        return { label: "Thời tiết ổn định", icon: "📅", color: "#d9d9d9", advice: "Không có cảnh báo thời tiết đặc biệt. Chúc bạn có buổi chụp ảnh vui vẻ!" };
    }
  };

  // Fetch dữ liệu thời tiết (song song thực tế 14 ngày & lưu trữ cùng kỳ năm ngoái)
  useEffect(() => {
    let active = true;
    const fetchWeather = async () => {
      setWeatherLoading(true);
      try {
        const lat = selectedWeatherCity.lat;
        const lon = selectedWeatherCity.lon;

        // 1. Lấy dự báo thời tiết thực tế 14 ngày tới
        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,relative_humidity_2m_max&timezone=auto&forecast_days=14`;

        // 2. Lấy dữ liệu lưu trữ lịch sử cho cả tháng hiển thị của năm trước
        const lastYearMonth = currentCalendarMonth.subtract(1, "year");
        const startDate = lastYearMonth.startOf("month").format("YYYY-MM-DD");
        const endDate = lastYearMonth.endOf("month").format("YYYY-MM-DD");
        const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${startDate}&end_date=${endDate}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,relative_humidity_2m_max&timezone=auto`;

        const [forecastRes, archiveRes] = await Promise.all([
          axios.get(forecastUrl).catch((err) => {
            console.error("Lỗi lấy dự báo thực tế:", err);
            return null;
          }),
          axios.get(archiveUrl).catch((err) => {
            console.error("Lỗi lấy dữ liệu lịch sử:", err);
            return null;
          }),
        ]);

        if (active) {
          const combinedData = {};

          // Phân tích dữ liệu lịch sử trước
          if (archiveRes && archiveRes.data && archiveRes.data.daily) {
            const daily = archiveRes.data.daily;
            daily.time.forEach((dateStr, idx) => {
              const parsedDate = dayjs(dateStr);
              const targetYear = currentCalendarMonth.year();
              const targetDate = parsedDate.year(targetYear).format("YYYY-MM-DD");

              combinedData[targetDate] = {
                code: daily.weather_code[idx],
                tempMax: Math.round(daily.temperature_2m_max[idx] || 0),
                tempMin: Math.round(daily.temperature_2m_min[idx] || 0),
                rainProb: (daily.precipitation_sum[idx] || 0) > 0.5 ? 70 : 10,
                precipitationSum: daily.precipitation_sum[idx] || 0,
                windMax: Math.round(daily.wind_speed_10m_max[idx] || 0),
                humidityMax: daily.relative_humidity_2m_max ? Math.round(daily.relative_humidity_2m_max[idx]) : null,
                isHistorical: true,
                historicalYear: parsedDate.year(),
              };
            });
          }

          // Phân tích dự báo thực tế và ghi đè những ngày bị trùng
          if (forecastRes && forecastRes.data && forecastRes.data.daily) {
            const daily = forecastRes.data.daily;
            daily.time.forEach((dateStr, idx) => {
              combinedData[dateStr] = {
                code: daily.weather_code[idx],
                tempMax: Math.round(daily.temperature_2m_max[idx]),
                tempMin: Math.round(daily.temperature_2m_min[idx]),
                rainProb: daily.precipitation_probability_max[idx],
                windMax: Math.round(daily.wind_speed_10m_max[idx]),
                humidityMax: daily.relative_humidity_2m_max ? Math.round(daily.relative_humidity_2m_max[idx]) : null,
                isHistorical: false,
              };
            });
          }

          setWeatherForecast(combinedData);
        }
      } catch (err) {
        console.error("Lỗi lấy dữ liệu thời tiết:", err);
        message.warning("Không thể tải thông tin thời tiết");
      } finally {
        if (active) setWeatherLoading(false);
      }
    };
    fetchWeather();
    return () => {
      active = false;
    };
  }, [selectedWeatherCity, currentCalendarMonth]);

  // Tạo lưới ngày trong tháng
  // Tạo các ô lịch của tháng hiện tại, gồm cả ngày đệm đầu/cuối tháng.
  const getCalendarCells = () => {
    const startWeekday = currentCalendarMonth.startOf("month").day();
    const totalDays = currentCalendarMonth.daysInMonth();
    const prevMonthDays = currentCalendarMonth.subtract(1, "month").daysInMonth();

    const cells = [];
    // Previous month filler days
    for (let i = startWeekday - 1; i >= 0; i--) {
      cells.push({
        date: currentCalendarMonth.subtract(1, "month").date(prevMonthDays - i),
        isCurrentMonth: false,
      });
    }
    // Current month days
    for (let i = 1; i <= totalDays; i++) {
      cells.push({
        date: currentCalendarMonth.date(i),
        isCurrentMonth: true,
      });
    }
    // Next month filler days to complete rows
    const totalCells = Math.ceil(cells.length / 7) * 7;
    const nextMonthDaysToAdd = totalCells - cells.length;
    for (let i = 1; i <= nextMonthDaysToAdd; i++) {
      cells.push({
        date: currentCalendarMonth.add(1, "month").date(i),
        isCurrentMonth: false,
      });
    }
    return cells;
  };

  const activeDate = isRangeMode ? rangeStartDate : selectedDate;
  const selectedDateStr = activeDate ? activeDate.format("YYYY-MM-DD") : null;
  const selectedWeather = selectedDateStr ? weatherForecast[selectedDateStr] : null;
  const selectedWeatherDetails = selectedWeather ? getWeatherDetails(selectedWeather.code) : null;

  // Guard: kiểm tra role trước (không early return ở đây vì vi phạm rules of hooks)
  // Xác định tài khoản admin để chặn admin dùng form đặt lịch khách hàng.
  const isAdmin = (() => {
    try {
      const u = JSON.parse(localStorage.getItem("user") || "null");
      return u?.role === "ADMIN";
    } catch {
      return false;
    }
  })();


  useEffect(() => {
    document.body.style.backgroundColor = "#FAF7F2";

    const fetchServices = async () => {
      try {
        const res = await axios.get(`${API_URL}/services`);
        const allServices = Array.isArray(res.data) ? res.data : res.data.services || [];
        setMainServices(allServices);
      } catch {
        message.error("Không thể tải danh sách dịch vụ");
      }
    };

    fetchServices();

    // Map các giá trị không phụ thuộc vào danh sách dịch vụ (địa điểm, weather city)
    if (location.state) {
      if (location.state.location) {
        form.setFieldsValue({ location: location.state.location });
      }
      if (location.state.weatherCity) {
        const city = FORECAST_LOCATIONS.find(c => c.name === location.state.weatherCity || c.id === location.state.weatherCity || c.regionName === location.state.weatherCity);
        if (city) setSelectedWeatherCity(city);
      }
      const coordinates = normalizeCoordinates(location.state.destinationCoordinates);
      if (coordinates) {
        setSelectedLocationCoordinates(coordinates);
        setGeocodedLocationLabel(location.state.location || "");
      }
    }

    return () => {
      document.body.style.backgroundColor = "";
    };
  }, [location, form]);

  // Khôi phục phiên đặt lịch khi quay lại từ trang xác nhận; nếu không có thì dùng dữ liệu điều hướng.
  useEffect(() => {
    const savedDraft = readSessionJson("pendingBookingDraft");
    if (savedDraft) {
      const restoredValues = { ...(savedDraft.formValues || {}) };
      if (restoredValues.appointmentDate) restoredValues.appointmentDate = dayjs(restoredValues.appointmentDate);
      form.setFieldsValue(restoredValues);
      setShootingType(savedDraft.shootingType || null);
      setSelectedDate(savedDraft.selectedDate ? dayjs(savedDraft.selectedDate) : null);
      setIsRangeMode(Boolean(savedDraft.isRangeMode));
      setRangeStartDate(savedDraft.rangeStartDate ? dayjs(savedDraft.rangeStartDate) : null);
      setRangeEndDate(savedDraft.rangeEndDate ? dayjs(savedDraft.rangeEndDate) : null);
      const monthDate = savedDraft.currentCalendarMonth || savedDraft.selectedDate || savedDraft.rangeStartDate;
      if (monthDate) setCurrentCalendarMonth(dayjs(monthDate));
      const city = FORECAST_LOCATIONS.find((item) =>
        item.id === savedDraft.weatherCityId || item.name === savedDraft.weatherCity || item.regionName === savedDraft.weatherCity
      );
      if (city) setSelectedWeatherCity(city);
      const restoredCoordinates = normalizeCoordinates(savedDraft.destinationCoordinates);
      if (restoredCoordinates) {
        setSelectedLocationCoordinates(restoredCoordinates);
        setGeocodedLocationLabel(restoredValues.location || "");
      }

      return;
    }

    if (!location.state || mainServices.length === 0) return;

    const initialValues = {};

    if (location.state.serviceIds && location.state.serviceIds.length > 0) {
      initialValues.serviceId = location.state.serviceIds;
    } else if (location.state.service_id) {
      initialValues.serviceId = Array.isArray(location.state.service_id)
        ? location.state.service_id
        : [location.state.service_id];
    }

    if (location.state.addonIds && location.state.addonIds.length > 0) {
      initialValues.extra_service_ids = location.state.addonIds;
    }

    if (Object.keys(initialValues).length > 0) {
      form.setFieldsValue(initialValues);
    }
  }, [mainServices, location.state, form]);

  // Navigation to confirm page instead of creating VNPAY
  // Đẩy dữ liệu sang trang xác nhận, chưa tạo đơn ở bước này.
  /**
   * Hàm gửi form Đặt lịch.
   * Xử lý: Validate dữ liệu, ghép thông tin thành payload và gọi API tạo booking mới.
   */
  const onFinish = async (values) => {
    try {
      if (!shootingType) {
        message.warning("Vui lòng chọn hình thức chụp (Studio hoặc Ngoại cảnh)");
        return;
      }
      if (!selectedDate) {
        message.warning("Vui lòng chọn ngày chụp trên lịch");
        return;
      }
      if (shootingType === "OUTDOOR" && travelEstimateLoading) {
        message.info("Đang tính phụ thu theo địa điểm. Vui lòng thử lại sau giây lát.");
        return;
      }

      const selectedMainIds = Array.isArray(values.serviceId) ? values.serviceId : (values.serviceId ? [values.serviceId] : []);
      if (selectedMainIds.length === 0) {
        message.warning("Vui lòng chọn gói dịch vụ");
        return;
      }

      const existingPendingData = readSessionJson("pendingBookingData");
      const existingPendingDraft = readSessionJson("pendingBookingDraft");
      const preservedNote =
        values.note !== undefined
          ? values.note
          : (existingPendingData?.note ?? existingPendingDraft?.formValues?.note ?? "");

      const submitData = {
        service_id: selectedMainIds[0],
        original_service_ids: selectedMainIds,
        // Keep main packages only in original_service_ids. extra_service_ids is reserved for real add-ons.
        extra_service_ids: Array.isArray(values.extra_service_ids) ? values.extra_service_ids : [],
        shoot_date: selectedDate.format("YYYY-MM-DD"),
        shooting_type: shootingType,
        location: shootingType === "STUDIO" ? "Cao Hiển Studio" : values.location,
        destination_id: shootingType === "OUTDOOR" ? selectedWeatherCity?.id : "",
        destination_coordinates: shootingType === "OUTDOOR" ? selectedLocationCoordinates : null,
        travel_estimate: shootingType === "OUTDOOR" ? travelEstimate : null,
        note: preservedNote,
      };

      const formValues = { ...values, note: preservedNote };
      if (selectedDate) formValues.appointmentDate = selectedDate.format("YYYY-MM-DD");
      sessionStorage.setItem("pendingBookingDraft", JSON.stringify({
        formValues,
        shootingType,
        selectedDate: selectedDate?.format("YYYY-MM-DD") || null,
        isRangeMode,
        rangeStartDate: rangeStartDate?.format("YYYY-MM-DD") || null,
        rangeEndDate: rangeEndDate?.format("YYYY-MM-DD") || null,
        weatherCity: selectedWeatherCity?.name || "",
        weatherCityId: selectedWeatherCity?.id || "",
        destinationCoordinates: shootingType === "OUTDOOR" ? selectedLocationCoordinates : null,
        currentCalendarMonth: currentCalendarMonth.format("YYYY-MM-DD"),
      }));
      sessionStorage.setItem("pendingBookingData", JSON.stringify(submitData));
      navigate("/booking/confirm", { state: { bookingData: submitData } });
    } catch (err) {
      console.error("Booking submission error:", err);
    }
  };

  // Calculate services lists
  const allServices = mainServices; // since we stored all services here

  // Lọc danh sách gói chính, loại các gói in ấn/gói đi kèm.
  const getMainServicesToDisplay = () => {
    return allServices.filter(s => {
      if (s.category === "PRINT") return false;
      if (s.allow_addon === true) return false;
      const nameLow = (s.name || "").toLowerCase();
      if (nameLow.includes("gói lẻ lễ tối") || nameLow.includes("gói thêm flycam")) return false;
      return true;
    });
  };

  // Lọc gói đi kèm theo gói chính đã chọn để tránh khách chọn sai combo.
  const getAddonServicesToDisplay = () => {
    const addons = [];
    const selectedMainIds = Array.isArray(serviceId) ? serviceId : (serviceId ? [serviceId] : []);
    const selectedMains = allServices.filter(s => selectedMainIds.includes(s._id));
    
    // Always include PRINT category
    addons.push(...allServices.filter(s => s.category === "PRINT"));
    addons.push(...allServices.filter(s => s.allow_addon === true));
    
    selectedMains.forEach(selectedMain => {
      if (selectedMain) {
        const mainName = (selectedMain.name || "").toLowerCase();
        
        // Nếu chọn Chụp truyền thống hoặc combo -> Thêm gói lẻ lễ tối...
        if (mainName.includes("chụp truyền thống") || mainName.includes("combo")) {
          const goiLe = allServices.find(s => (s.name || "").toLowerCase().includes("gói lẻ lễ tối"));
          if (goiLe && !addons.some(a => a._id === goiLe._id)) addons.push(goiLe);
        }
        
        // Nếu chọn Quay hoặc combo -> Thêm Flycam
        if (mainName.includes("quay") || mainName.includes("combo")) {
          const flycam = allServices.find(s => (s.name || "").toLowerCase().includes("gói thêm flycam"));
          if (flycam && !addons.some(a => a._id === flycam._id)) addons.push(flycam);
        }
      }
    });
    
    // Xóa trùng lặp (nếu có) và đẩy ưu tiên (gói lẻ, flycam lên đầu)
    const uniqueAddons = addons.filter((item, index, self) =>
      index === self.findIndex((t) => t._id === item._id)
    );
    
    // Sort: Flycam / Gói lẻ lên đầu, sau đó tới PRINT
    uniqueAddons.sort((a, b) => {
      const aIsSpecial = (a.name || "").toLowerCase().includes("gói lẻ lễ tối") || (a.name || "").toLowerCase().includes("gói thêm flycam");
      const bIsSpecial = (b.name || "").toLowerCase().includes("gói lẻ lễ tối") || (b.name || "").toLowerCase().includes("gói thêm flycam");
      if (aIsSpecial && !bIsSpecial) return -1;
      if (!aIsSpecial && bIsSpecial) return 1;
      return 0;
    });
    
    return uniqueAddons;
  };

  const mainServicesList = getMainServicesToDisplay();
  const addonServicesList = getAddonServicesToDisplay();

  const selectedAddonIds = Form.useWatch("extra_service_ids", form) || [];

  // Handle selectedAddonIds when serviceId changes
  useEffect(() => {
    // If user changes Main Service, we should clear addons that are no longer available
    const availableAddonIds = addonServicesList.map(a => a._id);
    const newSelectedAddons = selectedAddonIds.filter(id => availableAddonIds.includes(id));
    if (newSelectedAddons.length !== selectedAddonIds.length) {
      form.setFieldsValue({ extra_service_ids: newSelectedAddons });
    }
  }, [serviceId, allServices]);

  // Tính tổng tiền
  const selectedMainIds = Array.isArray(serviceId) ? serviceId : (serviceId ? [serviceId] : []);
  const selectedMainServices = allServices.filter(s => selectedMainIds.includes(s._id));
  const mainPrice = selectedMainServices.reduce((sum, s) => sum + Number(s.base_price || 0), 0);
  const addonsPrice = selectedAddonIds.reduce((sum, id) => {
    const addon = allServices.find(s => s._id === id);
    return sum + Number(addon?.base_price || 0);
  }, 0);
  const totalPrice = mainPrice + addonsPrice;

  const travelSurcharge = shootingType === "OUTDOOR" && !travelEstimate?.requiresQuote
    ? Number(travelEstimate?.surchargeAmount || 0)
    : 0;
  const finalPrice = Math.max(0, totalPrice + travelSurcharge);

  return (
    <>
      {isAdmin ? (
        <div style={{ maxWidth: 600, margin: "80px auto", padding: "0 20px" }}>
          <Result
            status="403"
            title="Không có quyền truy cập"
            subTitle="Tài khoản quản trị không thể đặt lịch qua luồng khách hàng. Vui lòng dùng chức năng Tạo đơn đặt hộ trong trang quản lý."
            extra={
              <Button
                type="primary"
                icon={<DashboardOutlined />}
                onClick={() => navigate("/admin/orders/create")}
                style={{ background: "#2f2f2f", border: "none" }}
              >
                Đi đến Tạo đơn đặt hộ
              </Button>
            }
          />
        </div>
      ) : (
        <div className="home-page-container" style={{ minHeight: "100vh", padding: "80px 0 60px", position: "relative" }}>
          <div className="glow-spotlight-light" style={{ top: "5%", left: "3%" }}></div>
          <div className="glow-spotlight-light" style={{ bottom: "10%", right: "5%" }}></div>
          <div className="glow-spotlight-light" style={{ top: "40%", right: "15%" }}></div>

          <div style={{ maxWidth: 1400, margin: "0 auto", padding: "0 24px", position: "relative", zIndex: 2 }}>

            <div style={{ textAlign: "center", marginBottom: 48 }}>
              <span style={{ color: "#BFA16A", letterSpacing: "3px", fontSize: "11px", fontWeight: "600", textTransform: "uppercase", display: "block", marginBottom: "15px" }}>
                BOOK AN APPOINTMENT
              </span>
              <h1 className="font-serif-luxury" style={{ color: "#1F1F1F", fontSize: "clamp(32px, 4vw, 48px)", fontWeight: 300, lineHeight: 1.2, margin: "0 0 16px 0", letterSpacing: "-0.5px" }}>
                Trải Nghiệm{" "}
                <span className="text-gold" style={{ fontStyle: "italic", fontWeight: 400 }}>Đẳng Cấp</span>
              </h1>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, margin: "0 auto 20px" }}>
                <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
                <div style={{ width: 6, height: 6, background: "#BFA16A", transform: "rotate(45deg)" }} />
                <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
              </div>
              <p style={{ color: "#555555", fontSize: "15.5px", lineHeight: 1.8, maxWidth: 560, margin: "0 auto", fontWeight: 300, letterSpacing: "0.5px" }}>
                Chọn gói dịch vụ, thêm các gói đi kèm và thời gian phù hợp. Hệ thống dự báo thời tiết thông minh giúp bạn lên kế hoạch hoàn hảo.
              </p>
            </div>

            <Form form={form} layout="vertical" onFinish={onFinish} className="booking-form-luxury">

              <div className="glass-panel" style={{ padding: "28px 24px", marginBottom: 28 }}>
                <Row gutter={[20, 20]}>
                  <Col xs={24} sm={12} lg={6}>
                    <Form.Item
                      label="Gói dịch vụ chính"
                      name="serviceId"
                      rules={[{ required: true, message: "Vui lòng chọn gói dịch vụ" }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        mode="multiple"
                        maxTagCount={1}
                        maxTagPlaceholder={(omittedValues) => `+${omittedValues.length}`}
                        optionLabelProp="label"
                        placeholder="Chọn gói dịch vụ..."
                        size="large"
                        popupClassName="booking-select-dropdown"
                      >
                        {mainServicesList.map((service) => (
                          <Select.Option key={service._id} value={service._id} label={service.name}>
                            <Checkbox checked={selectedMainIds.includes(service._id)} style={{ marginRight: 8 }} className="gold-checkbox" />
                            {service.name} — {Number(service.base_price || 0).toLocaleString("vi-VN")}đ
                          </Select.Option>
                        ))}
                      </Select>
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} lg={6}>
                    <Form.Item
                      label="Gói dịch vụ đi kèm"
                      name="extra_service_ids"
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        mode="multiple"
                        maxTagCount={1}
                        maxTagPlaceholder={(omittedValues) => `+${omittedValues.length}`}
                        optionLabelProp="label"
                        placeholder="Chọn các gói đi kèm..."
                        size="large"
                        popupClassName="booking-select-dropdown"
                        disabled={!serviceId || serviceId.length === 0}
                      >
                        {addonServicesList.map((service) => (
                          <Select.Option key={service._id} value={service._id} label={service.name}>
                            <Checkbox checked={selectedAddonIds.includes(service._id)} style={{ marginRight: 8 }} className="gold-checkbox" />
                            {service.name} (+{Number(service.base_price || 0).toLocaleString("vi-VN")}đ)
                          </Select.Option>
                        ))}
                      </Select>
                    </Form.Item>
                  </Col>
                  
                  <Col xs={24} sm={12} lg={6}>
                    <Form.Item
                      label="Hình thức chụp"
                      required
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        placeholder="Chọn hình thức chụp..."
                        size="large"
                        popupClassName="booking-select-dropdown"
                        value={shootingType}
                        onChange={handleShootingTypeChange}
                      >
                        <Select.Option value="STUDIO">Tại studio</Select.Option>
                        <Select.Option value="OUTDOOR">Ngoài trời (Ngoại cảnh)</Select.Option>
                      </Select>
                    </Form.Item>
                  </Col>

                  <Col xs={24} sm={12} lg={6}>
                    <Form.Item
                      label="Khu vực chụp"
                      required
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        showSearch
                        value={selectedWeatherCity?.name}
                        onChange={(val) => {
                          const city = FORECAST_LOCATIONS.find((c) => c.name === val);
                          if (city) {
                            clearLocationSearch();
                            setSelectedWeatherCity(city);
                            setSelectedLocationCoordinates(null);
                            setGeocodedLocationLabel("");
                            form.setFieldsValue({ location: undefined });
                          }
                        }}
                        filterOption={(input, option) =>
                          String(option?.children ?? "").toLocaleLowerCase("vi").includes(input.toLocaleLowerCase("vi"))
                        }
                        size="large"
                        popupClassName="booking-select-dropdown"
                        disabled={shootingType !== "OUTDOOR"}
                      >
                        {SHOOTING_LOCATION_TIERS.map((tierGroup) => (
                          <Select.OptGroup
                            key={tierGroup.tier}
                            label={`${tierGroup.tierName} (${tierGroup.surchargeText})`}
                          >
                            {tierGroup.locations.map((city) => (
                              <Select.Option key={city.name} value={city.name}>
                                {city.name} {city.tag ? `[${city.tag}]` : city.note ? `(${city.note})` : ""}
                              </Select.Option>
                            ))}
                          </Select.OptGroup>
                        ))}
                      </Select>
                    </Form.Item>
                    {shootingType === "OUTDOOR" && selectedWeatherCity && (
                      <div
                        style={{
                          marginTop: 6,
                          fontSize: 12,
                          lineHeight: 1.5,
                          padding: "8px 10px",
                          borderRadius: 6,
                          background: selectedWeatherCity.tier === 1 ? "rgba(82, 196, 26, 0.06)" : "rgba(250, 140, 22, 0.06)",
                          border: `1px solid ${selectedWeatherCity.tier === 1 ? "rgba(82, 196, 26, 0.18)" : "rgba(250, 140, 22, 0.18)"}`,
                        }}
                      >
                        <span style={{ color: travelEstimate?.requiresQuote ? "#d46b08" : travelEstimate?.surchargeAmount ? "#d46b08" : "#389e0d", fontWeight: 600 }}>
                          {`${travelEstimate?.requiresQuote ? "📞 " : travelEstimate?.surchargeAmount ? "🚗 " : "✅ "}Phụ thu dự tính: ${travelEstimate?.surchargeText || selectedWeatherCity.surchargeText}`}
                        </span>
                        <span style={{ color: "#777", display: "block", fontSize: 11, marginTop: 2 }}>
                          {travelEstimate?.distanceKm !== null && travelEstimate?.distanceKm !== undefined
                            ? `${travelEstimate.distanceKm} km một chiều · mốc trung tâm tham khảo`
                            : "Studio sẽ xác nhận tuyến và phụ thu chính thức"}
                        </span>
                        <span style={{ color: "#BFA16A", display: "block", fontSize: 11, marginTop: 4, fontWeight: 600 }}>
                          📋 Đây là giá dự tính. Nhân viên sẽ liên hệ để chốt nơi chụp cụ thể và xác nhận phụ thu chính thức.
                        </span>
                      </div>
                    )}
                  </Col>

                  {shootingType === "OUTDOOR" && (
                    <Col xs={24} sm={12} lg={6}>
                      <Form.Item
                        label="Địa điểm mong muốn"
                        name="location"
                        style={{ marginBottom: 0 }}
                      >
                        <AutoComplete
                          options={addressOptions}
                          onSearch={handleAddressSearch}
                          onSelect={(value, option) => {
                            const coordinates = normalizeCoordinates(option?.coordinates);
                            setSelectedLocationCoordinates(coordinates);
                            setGeocodedLocationLabel(value);
                          }}
                          onChange={(value) => {
                            if (value !== geocodedLocationLabel) {
                              setSelectedLocationCoordinates(null);
                              setGeocodedLocationLabel("");
                              setAddressOptions([]);
                            }
                          }}
                          filterOption={false}
                          notFoundContent={addressSearching ? "Đang tìm địa điểm..." : null}
                          popupClassName="booking-select-dropdown"
                        >
                          <Input
                            size="large"
                            prefix={<EnvironmentOutlined style={{ color: "#BFA16A" }} />}
                            placeholder={`Tìm địa điểm tại ${selectedWeatherCity?.regionName || selectedWeatherCity?.name || "khu vực đã chọn"}...`}
                          />
                        </AutoComplete>
                      </Form.Item>
                      <div style={{ fontSize: 11, color: "#888", marginTop: 4, lineHeight: 1.4 }}>
                        💡 Nhập tên địa điểm trong khu vực đã chọn và chọn gợi ý để xác định vị trí, tính phụ thu dự kiến.
                      </div>
                    </Col>
                  )}
                  {shootingType === "STUDIO" && (
                    <Col xs={24} sm={12} lg={6}>
                      <Form.Item label="Địa điểm" style={{ marginBottom: 0 }}>
                        <Input
                          size="large"
                          value="Cao Hiển Studio"
                          disabled
                          prefix={<EnvironmentOutlined style={{ color: "#BFA16A" }} />}
                        />
                      </Form.Item>
                    </Col>
                  )}
                </Row>
              </div>

              {/* ===== CALENDAR + WEATHER + TIME SLOTS ===== */}
              <div style={{ marginBottom: 28 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 24, marginBottom: 18, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <CloudOutlined style={{ color: "#BFA16A", fontSize: 16 }} />
                    <span style={{ fontWeight: 600, fontSize: 11, color: "#2F2F2F", textTransform: "uppercase", letterSpacing: 2 }}>
                      Chọn ngày chụp — Dự báo thời tiết
                    </span>
                  </div>
                  <Switch
                    checkedChildren="Nhiều ngày"
                    unCheckedChildren="1 ngày"
                    checked={isRangeMode}
                    onChange={(checked) => {
                      setIsRangeMode(checked);
                      setSelectedDate(null);
                      setRangeStartDate(null);
                      setRangeEndDate(null);
                      form.setFieldsValue({ appointmentDate: null });
                    }}
                    style={{ background: isRangeMode ? "#BFA16A" : "#ccc" }}
                  />
                </div>

                <Row gutter={[24, 24]}>
                  <Col xs={24} lg={15} style={{ display: "flex", flexDirection: "column" }}>
                    <div className="glass-panel" style={{ padding: 24, flex: 1, borderRadius: 8, display: "flex", flexDirection: "column" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, padding: "10px 12px", background: "rgba(191, 161, 106, 0.04)", border: "1px solid #E8DED2" }}>
                        <Button
                          icon={<LeftOutlined />}
                          onClick={() => setCurrentCalendarMonth(currentCalendarMonth.subtract(1, 'month'))}
                          disabled={currentCalendarMonth.isBefore(dayjs(), 'month')}
                          type="text"
                          style={{ color: "#2F2F2F" }}
                        />
                        <span className="font-serif-luxury" style={{ fontSize: 18, color: "#2F2F2F", fontWeight: 500 }}>
                          {MONTH_NAMES[currentCalendarMonth.month()]} {currentCalendarMonth.year()}
                        </span>
                        <Button
                          icon={<RightOutlined />}
                          onClick={() => setCurrentCalendarMonth(currentCalendarMonth.add(1, 'month'))}
                          type="text"
                          style={{ color: "#2F2F2F" }}
                        />
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", textAlign: "center", fontWeight: 600, marginBottom: 10 }}>
                        {WEEKDAYS.map(d => (
                          <div key={d} style={{ color: d === "CN" ? "#cf1322" : "#555", fontSize: 12, paddingBottom: 8, borderBottom: "1px solid #f0ebe3" }}>{d}</div>
                        ))}
                      </div>

                      {weatherLoading ? (
                        <div style={{ height: 380, display: "flex", justifyContent: "center", alignItems: "center", color: "#BFA16A", fontSize: 14 }}>
                          <span className="booking-loading-spinner" style={{ marginRight: 8 }}>⏳</span>
                          Đang tải dữ liệu thời tiết...
                        </div>
                      ) : (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6 }}>
                          {getCalendarCells().map((cell, idx) => {
                            const dateStr = cell.date.format("YYYY-MM-DD");
                            const isPast = cell.date.isBefore(dayjs().startOf('day'));
                            let isSelected = false;
                            let isInRange = false;

                            if (isRangeMode) {
                              const isStart = rangeStartDate && cell.date.isSame(rangeStartDate, 'day');
                              const isEnd = rangeEndDate && cell.date.isSame(rangeEndDate, 'day');
                              isSelected = isStart || isEnd;
                              if (rangeStartDate && rangeEndDate) {
                                isInRange = cell.date.isAfter(rangeStartDate, 'day') && cell.date.isBefore(rangeEndDate, 'day');
                              }
                            } else {
                              isSelected = selectedDate && cell.date.isSame(selectedDate, 'day');
                            }

                            const weather = weatherForecast[dateStr];
                            const details = weather ? getWeatherDetails(weather.code) : null;
                            const special = getSpecialDayInfo(cell.date);
                            const isSpecialClosed = special?.isClosed;
                            const daySchedule = publicScheduleDays[dateStr];
                            const hasScheduleSlots = Boolean(
                              daySchedule && daySchedule.totalSlots > 0 && !isPast && !isSpecialClosed
                            );

                            const specialClass = isSpecialClosed
                              ? " cal-cell-closed"
                              : special?.isNational
                              ? " cal-cell-national"
                              : special?.isStudio
                              ? " cal-cell-studio"
                              : "";

                            return (
                              <div
                                key={idx}
                                className={`cal-cell${isPast ? " cal-cell-disabled" : ""}${isSelected ? " cal-cell-active" : ""}${isInRange ? " cal-cell-range" : ""}${specialClass}`}
                                onClick={() => {
                                  if (isPast) return;

                                  if (isSpecialClosed) {
                                    message.warning(
                                      `Studio tạm đóng cửa nghỉ nhận lịch vào ngày ${cell.date.format("DD/MM/YYYY")} (${special.name || "Kỳ nghỉ studio"}). Vui lòng chọn ngày khác!`
                                    );
                                    return;
                                  }

                                  if (isRangeMode) {
                                    if (!rangeStartDate || (rangeStartDate && rangeEndDate)) {
                                      setRangeStartDate(cell.date);
                                      setRangeEndDate(null);
                                      form.setFieldsValue({ appointmentDate: null });
                                    } else {
                                      if (cell.date.isBefore(rangeStartDate, 'day')) {
                                        setRangeStartDate(cell.date);
                                        setRangeEndDate(null);
                                        form.setFieldsValue({ appointmentDate: null });
                                      } else if (cell.date.isSame(rangeStartDate, 'day')) {
                                        setRangeStartDate(null);
                                        setRangeEndDate(null);
                                        form.setFieldsValue({ appointmentDate: null });
                                      } else {
                                        setRangeEndDate(cell.date);
                                        form.setFieldsValue({ appointmentDate: rangeStartDate });
                                      }
                                    }
                                  } else {
                                    setSelectedDate(cell.date);
                                    form.setFieldsValue({ appointmentDate: cell.date });
                                  }
                                }}
                                style={{ opacity: cell.isCurrentMonth ? 1 : 0.3 }}
                              >
                                <div className="cal-cell-header">
                                  <div style={{ display: "flex", alignItems: "baseline", gap: 3, justifyContent: "center" }}>
                                    <span
                                      className="cal-cell-day"
                                      style={{
                                        color: isPast
                                          ? "#ccc"
                                          : isSpecialClosed
                                          ? "#cf1322"
                                          : special?.isNational
                                          ? "#cf1322"
                                          : special?.isStudio
                                          ? "#722ed1"
                                          : cell.date.day() === 0
                                          ? "#cf1322"
                                          : "#2F2F2F",
                                        fontWeight: special?.isNational || special?.isStudio ? 700 : 500,
                                      }}
                                    >
                                      {cell.date.date()}
                                    </span>

                                    {special?.lunar && cell.isCurrentMonth && (
                                      <span
                                        className={`cal-cell-lunar${
                                          special.lunar.isFirstDayOfMonth || special.lunar.isFullMoon
                                            ? " cal-cell-lunar-highlight"
                                            : ""
                                        }`}
                                        title={
                                          special.lunar.holidayName
                                            ? `${special.lunar.holidayName} (${special.lunar.fullLabel})`
                                            : special.lunar.fullLabel
                                        }
                                      >
                                        {special.lunar.shortLabel}
                                      </span>
                                    )}
                                  </div>

                                  {special?.holiday && (
                                    <div
                                      className="cal-cell-badge"
                                      style={{
                                        backgroundColor:
                                          special.color || (special.isNational ? "#cf1322" : "#722ed1"),
                                      }}
                                      title={`${special.name}${special.isClosed ? " (Studio tạm nghỉ)" : ""}${
                                        special.surchargeNote ? ` - ${special.surchargeNote}` : ""
                                      }`}
                                    >
                                      {special.isClosed ? "🔒 Nghỉ" : special.isNational ? "🇻🇳 Lễ" : "📸 Studio"}
                                    </div>
                                  )}

                                  {hasScheduleSlots && !special?.isClosed && (
                                    <div
                                      className={`cal-cell-schedule-badge${
                                        daySchedule.isNearlyFull ? " cal-cell-schedule-busy" : ""
                                      }`}
                                      title={`Studio đã có ${daySchedule.totalSlots} ca chụp trong ngày (${daySchedule.slots
                                        .map((sl) => `${sl.start_time_label || sl.startTime}–${sl.end_time_label || sl.endTime}`)
                                        .join(", ")}). Bạn vẫn có thể chọn ngày này để đặt vào khung giờ trống hoặc để Studio tư vấn!`}
                                    >
                                      Đã có {daySchedule.totalSlots} ca
                                    </div>
                                  )}
                                </div>

                                {weather && details && (
                                  <div className="cal-cell-weather">
                                    <span className="cal-cell-icon" title={details.label}>{details.icon}</span>
                                    <span className="cal-cell-temp">{weather.tempMin}°—{weather.tempMax}°</span>
                                    {weather.rainProb > 50 && (
                                      <span className="cal-cell-rain-dot" title={`Mưa ${weather.rainProb}%`} />
                                    )}
                                  </div>
                                )}
                                {!weather && !isPast && cell.isCurrentMonth && (
                                  <div className="cal-cell-weather">
                                    <span style={{ fontSize: 14, color: "#d9d0c3" }}>📅</span>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 16, paddingTop: 12, borderTop: "1px solid #f0ebe3", fontSize: 11, color: "#888", alignItems: "center" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#cf1322", display: "inline-block" }}></span>
                          <strong style={{ color: "#cf1322" }}>Lễ Quốc Gia</strong>
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#722ed1", display: "inline-block" }}></span>
                          <strong style={{ color: "#722ed1" }}>Lịch Studio / Nghỉ</strong>
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#d48806", display: "inline-block" }}></span>
                          <strong style={{ color: "#ad6800" }}>Đã có ca chụp (Vẫn chọn được giờ trống)</strong>
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <strong style={{ color: "#bfa16a" }}>15/8</strong>
                          <span>Mùng 1 / Rằm ÂL</span>
                        </span>
                        <span style={{ borderLeft: "1px solid #ddd", height: 12, margin: "0 2px" }}></span>
                        <span>☀️ Nắng</span>
                        <span>🌤️ Ít mây</span>
                        <span>☁️ Nhiều mây</span>
                        <span>🌧️ Mưa</span>
                        <span>🌦️ Mưa rào</span>
                        <span>⛈️ Dông sét</span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#1890ff", display: "inline-block" }}></span>
                          Mưa &gt;50%
                        </span>
                      </div>
                    </div>
                  </Col>

                  <Col xs={24} lg={9} style={{ display: "flex", flexDirection: "column" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 20, flex: 1 }}>
                      {activeDate ? (
                        <>
                          {isRangeMode && !rangeEndDate && (
                            <div style={{ marginBottom: 14, fontSize: 13, color: "#cf1322", fontWeight: "500", textAlign: "center", background: "rgba(207, 19, 34, 0.05)", padding: "10px 12px", border: "1px dashed rgba(207, 19, 34, 0.2)", borderRadius: 6 }}>
                              ⚠️ Vui lòng chọn ngày kết thúc trên lịch
                            </div>
                          )}
                          {(() => {
                            const activeSpecial = getSpecialDayInfo(activeDate);
                            const activeDaySchedule = selectedDateStr ? publicScheduleDays[selectedDateStr] : null;
                            const hasSlots = Boolean(activeDaySchedule && activeDaySchedule.totalSlots > 0);
                            const sessionStatuses = getCustomerSessionStatuses(activeDaySchedule);
                            const WEEKDAY_FULL = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];
                            const tlPct = (m) => Math.min(100, Math.max(0, ((m - 420) / (1320 - 420)) * 100));
                            const toMin = (str) => {
                              if (!str || !str.includes(":")) return 0;
                              const [h, m] = str.split(":").map(Number);
                              return h * 60 + m;
                            };
                            const stateStyle = {
                              free: { bg: "#f6ffed", border: "#b7eb8f", color: "#389e0d" },
                              partial: { bg: "#fff7e6", border: "#ffd591", color: "#d46b08" },
                              busy: { bg: "#fff1f0", border: "#ffccc7", color: "#cf1322" },
                            };

                            return (
                              <>
                                {/* ===== CARD 1: TÌNH TRẠNG LỊCH STUDIO ===== */}
                                <div className="glass-panel" style={{ padding: 22, borderRadius: 8 }}>
                                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", borderBottom: "1px dashed #E8DED2", paddingBottom: 10, marginBottom: 14 }}>
                                    <h4 className="font-serif-luxury" style={{ margin: 0, fontSize: 17, color: "#2F2F2F", display: "flex", alignItems: "center", gap: 8 }}>
                                      <CalendarOutlined style={{ color: "#BFA16A" }} />
                                      Lịch Studio
                                    </h4>
                                    {activeSpecial?.isClosed ? (
                                      <Tag color="red" style={{ margin: 0 }}>Studio nghỉ</Tag>
                                    ) : hasSlots ? (
                                      <Tag color="gold" style={{ margin: 0 }}>Đã có {activeDaySchedule.totalSlots} ca trong ngày</Tag>
                                    ) : (
                                      <Tag color="green" style={{ margin: 0 }}>Còn trống cả ngày</Tag>
                                    )}
                                  </div>

                                  <div style={{ fontSize: 13, color: "#555", marginBottom: 14, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <strong style={{ color: "#2F2F2F" }}>
                                      {WEEKDAY_FULL[activeDate.day()]}, {activeDate.format("DD/MM/YYYY")}
                                    </strong>
                                    {isRangeMode && <span style={{ fontSize: 11, color: "#999" }}>(ngày bắt đầu)</span>}
                                    {activeSpecial?.lunar && (
                                      <span style={{ fontSize: 12, color: "#888" }}>
                                        🌙 {activeSpecial.lunar.fullLabel}
                                        {activeSpecial.lunar.holidayName && (
                                          <Tag color="gold" style={{ margin: "0 0 0 6px", fontSize: 11 }}>{activeSpecial.lunar.holidayName}</Tag>
                                        )}
                                      </span>
                                    )}
                                  </div>

                                  {activeSpecial?.holiday && (
                                    <div
                                      style={{
                                        marginBottom: 14,
                                        padding: "10px 14px",
                                        borderRadius: 6,
                                        background: activeSpecial.isNational ? "rgba(207, 19, 34, 0.06)" : "rgba(114, 46, 209, 0.06)",
                                        border: `1px solid ${activeSpecial.isNational ? "#ffa39e" : "#d3adf7"}`,
                                        display: "flex",
                                        alignItems: "flex-start",
                                        gap: 10,
                                      }}
                                    >
                                      <span style={{ fontSize: 20 }}>{activeSpecial.isNational ? "🇻🇳" : "📸"}</span>
                                      <div style={{ flex: 1 }}>
                                        <div style={{ fontWeight: 600, color: activeSpecial.isNational ? "#cf1322" : "#722ed1", fontSize: 13.5 }}>
                                          {activeSpecial.name}
                                        </div>
                                        {activeSpecial.holiday.description && (
                                          <div style={{ fontSize: 12, color: "#666", marginTop: 2 }}>{activeSpecial.holiday.description}</div>
                                        )}
                                        {activeSpecial.surchargeNote && (
                                          <div style={{ fontSize: 12, color: "#fa8c16", fontWeight: 500, marginTop: 4 }}>⚡ {activeSpecial.surchargeNote}</div>
                                        )}
                                        {activeSpecial.isClosed && (
                                          <div style={{ fontSize: 12, color: "#cf1322", fontWeight: 600, marginTop: 4 }}>
                                            🔒 Studio tạm nghỉ nhận lịch vào ngày này.
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  )}

                                  {!activeSpecial?.isClosed && (
                                    <>
                                      {/* 3 ca trong ngày */}
                                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 12 }}>
                                        {sessionStatuses.map((s) => {
                                          const st = stateStyle[s.state];
                                          return (
                                            <div key={s.key} style={{ background: st.bg, border: `1px solid ${st.border}`, borderRadius: 8, padding: "8px 6px", textAlign: "center" }}>
                                              <div style={{ fontSize: 12.5, fontWeight: 700, color: st.color }}>{s.label}</div>
                                              <div style={{ fontSize: 10.5, color: "#888", margin: "1px 0 3px" }}>{s.range}</div>
                                              <div style={{ fontSize: 11, fontWeight: 600, color: st.color }}>
                                                {s.state === "free" ? "Còn trống" : s.state === "partial" ? `Trống từ ${s.freeAfter}` : "Đã có lịch"}
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>

                                      {/* Thanh timeline trong ngày */}
                                      <div style={{ marginBottom: hasSlots ? 12 : 8 }}>
                                        <div style={{ position: "relative", height: 12, background: "#f3efe7", borderRadius: 6, overflow: "hidden" }}>
                                          {(activeDaySchedule?.slots || []).map((slot, sIdx) => {
                                            const sStart = slot.start_time_label || slot.startTime || "";
                                            const sEnd = slot.end_time_label || slot.endTime || "";
                                            const sType = slot.shooting_type || slot.shootingType || "STUDIO";
                                            return (
                                              <div
                                                key={sIdx}
                                                title={`${sStart} – ${sEnd}`}
                                                style={{
                                                  position: "absolute",
                                                  top: 1,
                                                  bottom: 1,
                                                  left: `${tlPct(toMin(sStart))}%`,
                                                  width: `${Math.max(tlPct(toMin(sEnd)) - tlPct(toMin(sStart)), 2)}%`,
                                                  borderRadius: 4,
                                                  background: sType === "OUTDOOR" ? "#fa8c16" : "#BFA16A",
                                                  opacity: 0.9,
                                                }}
                                              />
                                            );
                                          })}
                                        </div>
                                        <div style={{ position: "relative", height: 14, fontSize: 10, color: "#aaa", marginTop: 2 }}>
                                          {[8, 12, 17, 21].map((h) => (
                                            <span key={h} style={{ position: "absolute", left: `${tlPct(h * 60)}%`, transform: "translateX(-50%)" }}>{h}h</span>
                                          ))}
                                        </div>
                                      </div>

                                      {hasSlots && (
                                        <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
                                          {activeDaySchedule.slots.map((slot, sIdx) => {
                                            const sStart = slot.start_time_label || slot.startTime || "";
                                            const sEnd = slot.end_time_label || slot.endTime || "";
                                            const sType = slot.shooting_type || slot.shootingType || "STUDIO";
                                            return (
                                              <div
                                                key={sIdx}
                                                style={{
                                                  display: "flex",
                                                  justifyContent: "space-between",
                                                  alignItems: "center",
                                                  background: "#fff",
                                                  border: "1px solid #f0e6d2",
                                                  borderRadius: 6,
                                                  padding: "5px 10px",
                                                  fontSize: 12,
                                                }}
                                              >
                                                <strong style={{ color: "#2F2F2F" }}>🕒 {sStart} – {sEnd}</strong>
                                                <span style={{ color: "#8c6d2c", fontWeight: 500 }}>
                                                  {sType === "OUTDOOR" ? "🌿 Ngoại cảnh" : "🏠 Tại Studio"}
                                                </span>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      )}

                                      <div style={{ fontSize: 12, color: "#666", lineHeight: 1.6, background: "rgba(191, 161, 106, 0.06)", borderLeft: "3px solid #BFA16A", padding: "8px 12px" }}>
                                        {hasSlots
                                          ? "💡 Bạn vẫn có thể chọn ngày này. Sau khi gửi yêu cầu, Cao Hiển Studio sẽ liên hệ tư vấn và chốt khung giờ trống phù hợp nhất (hoặc gợi ý ngày khác nếu cần)."
                                          : "✅ Tất cả các khung giờ trong ngày đang trống — thời điểm thuận lợi để đặt lịch."}
                                      </div>
                                    </>
                                  )}
                                </div>
                              </>
                            );
                          })()}

                          {/* ===== CARD 2: THỜI TIẾT ===== */}
                          <div className="glass-panel" style={{ padding: 22, borderRadius: 8 }}>
                            <h4 className="font-serif-luxury" style={{ margin: "0 0 16px 0", fontSize: 17, color: "#2F2F2F", borderBottom: "1px dashed #E8DED2", paddingBottom: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <CloudOutlined style={{ color: "#BFA16A" }} />
                              {isRangeMode ? (
                                <span>Thời tiết ngày bắt đầu: {rangeStartDate?.format("DD/MM/YYYY")}</span>
                              ) : (
                                <span>Thời tiết ngày {selectedDate?.format("DD/MM/YYYY")}</span>
                              )}
                              {selectedWeather?.isHistorical && (
                                <span style={{ fontSize: 10, color: "#BFA16A", background: "rgba(191,161,106,0.08)", padding: "2px 8px", borderRadius: 4, marginLeft: "auto", fontWeight: 500, letterSpacing: "0.5px" }}>
                                  Dữ liệu lịch sử {selectedWeather.historicalYear}
                                </span>
                              )}
                            </h4>

                            {selectedWeather && selectedWeatherDetails ? (
                              <div>
                                <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16, padding: 14, background: "linear-gradient(135deg, rgba(191,161,106,0.04), rgba(191,161,106,0.08))", border: "1px solid rgba(191,161,106,0.12)" }}>
                                  <span style={{ fontSize: 42 }}>{selectedWeatherDetails.icon}</span>
                                  <div>
                                    <div style={{ fontWeight: "bold", fontSize: 16, color: selectedWeatherDetails.color, marginBottom: 2 }}>
                                      {selectedWeatherDetails.label}
                                      {selectedWeather.isHistorical && " (Xu hướng)"}
                                    </div>
                                    <div style={{ fontSize: 14, color: "#555" }}>
                                      🌡️ {selectedWeather.tempMin}°C – {selectedWeather.tempMax}°C
                                    </div>
                                  </div>
                                </div>

                                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 13, color: "#555", marginBottom: 16 }}>
                                  <div style={{ background: "#fdfbf8", padding: "10px 12px", border: "1px solid #f0ebe3" }}>
                                    💧 {selectedWeather.isHistorical ? "Lượng mưa: " : "Khả năng mưa: "}
                                    <strong>{selectedWeather.isHistorical ? `${selectedWeather.precipitationSum} mm` : `${selectedWeather.rainProb}%`}</strong>
                                  </div>
                                  <div style={{ background: "#fdfbf8", padding: "10px 12px", border: "1px solid #f0ebe3" }}>
                                    💨 Gió: <strong>{selectedWeather.windMax} km/h</strong>
                                  </div>
                                  {selectedWeather.humidityMax && (
                                    <div style={{ gridColumn: "span 2", background: "#fdfbf8", padding: "10px 12px", border: "1px solid #f0ebe3" }}>
                                      💦 Độ ẩm: <strong>{selectedWeather.humidityMax}%</strong>
                                    </div>
                                  )}
                                </div>

                                <div style={{ background: "rgba(191, 161, 106, 0.06)", padding: "14px 16px", borderLeft: "4px solid #BFA16A", fontSize: 13, color: "#555", lineHeight: 1.6 }}>
                                  <strong style={{ color: "#BFA16A" }}>💡 Lời khuyên{selectedWeather.isHistorical ? " (dựa trên thời tiết cùng kỳ)" : ""}:</strong><br />
                                  {selectedWeatherDetails.advice}

                                  <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px dashed rgba(191, 161, 106, 0.25)", fontSize: 12, color: "#666" }}>
                                    {selectedWeather.isHistorical ? (
                                      <span>
                                        ⚠️ <strong>Lưu ý:</strong> Dữ liệu trên dùng để tham khảo xu hướng thời tiết. Dự báo thời tiết thực tế cho ngày chụp này sẽ chính thức khả dụng và chính xác nhất từ 14 ngày trước ngày chụp.
                                      </span>
                                    ) : (
                                      <span>
                                        📝 <strong>Lưu ý:</strong> Dự báo thời tiết thực tế có độ chính xác cao nhất trong vòng 3-7 ngày trước ngày chụp.
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div>
                                <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16, padding: 14, background: "rgba(0,0,0,0.02)", border: "1px solid #f0ebe3" }}>
                                  <span style={{ fontSize: 42 }}>📅</span>
                                  <div>
                                    <div style={{ fontWeight: "bold", fontSize: 16, color: "#777" }}>Dự báo chưa khả dụng</div>
                                    <div style={{ fontSize: 13, color: "#888" }}>Chỉ hỗ trợ dự báo trong vòng 14 ngày tới.</div>
                                  </div>
                                </div>
                                <div style={{ background: "rgba(191, 161, 106, 0.06)", padding: "14px 16px", borderLeft: "4px solid #BFA16A", fontSize: 13, color: "#555", lineHeight: 1.6 }}>
                                  <strong style={{ color: "#BFA16A" }}>💡 Lời khuyên:</strong><br />
                                  Đây là lịch chụp xa. Bạn nên kiểm tra lại dự báo trước ngày chụp 3 ngày.
                                </div>
                              </div>
                            )}
                          </div>

                        </>
                      ) : (
                        <div className="glass-panel" style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", padding: "48px 32px", textAlign: "center", borderRadius: 8 }}>
                          <span style={{ fontSize: 52, marginBottom: 16, opacity: 0.5 }}>📅</span>
                          <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8, color: "#555" }}>Chưa chọn ngày chụp</div>
                          <div style={{ fontSize: 13, lineHeight: 1.7, maxWidth: 260, color: "#888" }}>
                            {isRangeMode
                              ? "Bấm chọn ngày bắt đầu và ngày kết thúc trên lịch để gửi studio tư vấn lịch chụp."
                              : "Bấm chọn một ngày trên lịch. Studio sẽ liên hệ để tư vấn và chốt buổi, giờ chụp."}
                          </div>
                        </div>
                      )}
                    </div>
                  </Col>
                </Row>

                <Form.Item
                  name="appointmentDate"
                  rules={[{ required: true, message: "Vui lòng chọn ngày chụp trên lịch" }]}
                  style={{ display: "none" }}
                >
                  <Input type="hidden" />
                </Form.Item>
              </div>

              {/* ===== SUMMARY & SUBMIT ===== */}
              <div style={{ marginTop: 30 }}>
                <Row gutter={[24, 24]}>
                  {/* Tóm tắt chi phí (Chia cột 3 phần sang trọng, Tổng cộng bên phải) */}
                  <Col xs={24}>
                    <div className="glass-panel" style={{ padding: "24px 28px", borderRadius: 8 }}>
                      <div style={{ marginBottom: 20, paddingBottom: 12, borderBottom: "1px solid #E8DED2" }}>
                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: "#2F2F2F", textTransform: "uppercase", letterSpacing: "1px" }}>
                          Tóm Tắt Chi Phí
                        </h3>
                      </div>

                      <Row gutter={[24, 20]} align="top">
                        {/* Cột 1: Dịch vụ chính */}
                        <Col xs={24} md={12} lg={6}>
                          <span style={{ color: "#888", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", fontWeight: 600, display: "block", marginBottom: 8 }}>
                            Dịch Vụ Chính
                          </span>
                          {selectedMainServices.length > 0 ? (
                            selectedMainServices.map(service => (
                              <div key={service._id} style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5, color: "#2F2F2F", marginBottom: 6 }}>
                                <span>- {service.name}</span>
                                <span style={{ fontWeight: 500, color: "#555" }}>{Number(service.base_price || 0).toLocaleString("vi-VN")}đ</span>
                              </div>
                            ))
                          ) : (
                            <div style={{ fontSize: 13, color: "#aaa", fontStyle: "italic" }}>Chưa chọn</div>
                          )}
                        </Col>

                        {/* Cột 2: Các gói đi kèm */}
                        <Col xs={24} md={12} lg={6} className="booking-cost-column booking-cost-divider">
                          <span style={{ color: "#888", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", fontWeight: 600, display: "block", marginBottom: 8 }}>
                            Các Gói Đi Kèm
                          </span>
                          {selectedAddonIds.length > 0 ? (
                            selectedAddonIds.map(id => {
                              const addon = allServices.find(s => s._id === id);
                              return addon ? (
                                <div key={id} style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5, color: "#2F2F2F", marginBottom: 6 }}>
                                  <span>+ {addon.name}</span>
                                  <span style={{ fontWeight: 500, color: "#555" }}>{Number(addon.base_price).toLocaleString("vi-VN")}đ</span>
                                </div>
                              ) : null;
                            })
                          ) : (
                            <div style={{ fontSize: 13, color: "#aaa", fontStyle: "italic" }}>Chưa chọn</div>
                          )}
                        </Col>

                        {/* Cột 3: Phụ thu dự tính */}
                        <Col xs={24} md={12} lg={6} className="booking-cost-column booking-cost-divider">
                          <span style={{ color: "#888", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", fontWeight: 600, display: "block", marginBottom: 8 }}>
                            Phụ Thu Dự Tính
                          </span>
                          <div style={{ fontSize: 13.5, color: "#2F2F2F", fontWeight: 500 }}>
                            {shootingType === "OUTDOOR"
                              ? travelEstimateLoading
                                ? "Đang tính phụ thu..."
                                : travelEstimate?.requiresQuote
                                  ? "Studio xác nhận"
                                  : `${travelSurcharge.toLocaleString("vi-VN")}đ`
                              : shootingType === "STUDIO" ? "Không áp dụng" : "Chọn hình thức chụp"}
                          </div>
                          {shootingType === "OUTDOOR" && travelEstimate?.distanceKm !== null && travelEstimate?.distanceKm !== undefined && (
                            <div style={{ fontSize: 11, color: "#777", marginTop: 4 }}>
                              {travelEstimate.distanceKm} km một chiều
                              {travelEstimate.source === "CITY_REFERENCE" ? " · mốc trung tâm" : " · địa điểm đã chọn"}
                            </div>
                          )}
                        </Col>

                        {/* Cột 4: Tổng cộng */}
                        <Col xs={24} md={12} lg={6} className="booking-cost-column booking-cost-divider" style={{ textAlign: "right", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                          <span style={{ color: "#888", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", fontWeight: 600, display: "block", marginBottom: 4 }}>
                            {travelEstimate?.requiresQuote && shootingType === "OUTDOOR" ? "Tạm tính (chưa gồm phụ thu)" : "Tổng Cộng (dự tính)"}
                          </span>
                          <div style={{ fontSize: 24, fontWeight: 700, color: "#BFA16A" }}>
                            {finalPrice.toLocaleString("vi-VN")}đ
                          </div>
                          <div style={{ fontSize: 12, color: "#666", marginTop: 6, fontWeight: 500 }}>
                            Tiền cọc (30%): <span style={{ color: "#2F2F2F", fontWeight: 600 }}>{Math.round(finalPrice * 0.3).toLocaleString("vi-VN")}đ</span>
                          </div>
                          {shootingType === "OUTDOOR" && (
                            <div style={{ fontSize: 10, color: "#999", marginTop: 4, lineHeight: 1.3 }}>
                              * Nhân viên sẽ liên hệ chốt nơi chụp & phụ thu chính thức
                            </div>
                          )}
                        </Col>
                      </Row>
                    </div>
                  </Col>
                </Row>



                <div style={{ marginTop: 32 }}>
                  {isRangeMode ? (
                    <button
                      type="button"
                      className="btn-premium-gold"
                      style={{ width: "100%", justifyContent: "center", height: 54, fontSize: 15, letterSpacing: 3, borderRadius: 8 }}
                      onClick={() => {
                        const serviceVal = form.getFieldValue("serviceId");
                        const addonVal = form.getFieldValue("extra_service_ids");
                        const locationVal = form.getFieldValue("location");
                        const mainIds = Array.isArray(serviceVal) ? serviceVal : (serviceVal ? [serviceVal] : []);
                        const addonIds = Array.isArray(addonVal) ? addonVal : [];
                        navigate("/contact", {
                          state: {
                            serviceIds: mainIds,
                            addonIds: addonIds,
                            weatherCity: selectedWeatherCity.name,
                            location: locationVal || "",
                            startDate: rangeStartDate ? rangeStartDate.format("YYYY-MM-DD") : "",
                            endDate: rangeEndDate ? rangeEndDate.format("YYYY-MM-DD") : "",
                            isMultiDay: true,
                          }
                        });
                      }}
                    >
                      📞 LIÊN HỆ TƯ VẤN
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="btn-premium-gold"
                      style={{ width: "100%", justifyContent: "center", height: 54, fontSize: 15, letterSpacing: 3, borderRadius: 8 }}
                    >
                      TIẾP TỤC ĐỂ XÁC NHẬN
                    </button>
                  )}
                </div>
              </div>
            </Form>
          </div>

          {/* ===== SCOPED STYLES ===== */}
          <style>{`
            /* Note Textarea Stretch */
            .booking-form-luxury .note-form-item {
              height: 100%;
              width: 100% !important;
              display: flex;
              flex-direction: column;
            }
            .booking-form-luxury .note-form-item .ant-form-item-control {
              flex: 1;
              width: 100% !important;
              display: flex;
              flex-direction: column;
            }
            .booking-form-luxury .note-form-item .ant-form-item-control-input {
              flex: 1;
              width: 100% !important;
              display: flex;
              flex-direction: column;
            }
            .booking-form-luxury .note-form-item .ant-form-item-control-input-content {
              flex: 1;
              width: 100% !important;
              display: flex;
              flex-direction: column;
            }
            .booking-form-luxury .note-form-item textarea {
              height: 100% !important;
              width: 100% !important;
              flex: 1;
            }

            /* Form Label Styling */
            .booking-form-luxury .ant-form-item-label > label {
              color: #555 !important;
              font-size: 12px !important;
              letter-spacing: 1px !important;
              text-transform: uppercase !important;
              font-weight: 500 !important;
              font-family: 'Outfit', sans-serif !important;
            }

            /* Select Styling — compatible with Ant Design 5 */
            .booking-form-luxury .ant-select-selector {
              background-color: #FAFAFA !important;
              border: 1px solid #E8DED2 !important;
              border-radius: 8px !important;
              font-family: 'Outfit', sans-serif !important;
              transition: all 0.3s ease !important;
            }
            .booking-form-luxury .ant-select-focused .ant-select-selector,
            .booking-form-luxury .ant-select-selector:hover {
              border-color: #BFA16A !important;
              box-shadow: 0 0 0 2px rgba(191, 161, 106, 0.1) !important;
            }
            .booking-form-luxury .ant-select-selection-placeholder {
              color: #aaa !important;
            }
            /* Force single line (no wrap) for selected items container */
            .booking-form-luxury .ant-select-selection-overflow {
              flex-wrap: nowrap !important;
              overflow: hidden !important;
            }
            .booking-form-luxury .ant-select-selection-item {
              background-color: rgba(191, 161, 106, 0.08) !important;
              border: 1px solid rgba(191, 161, 106, 0.2) !important;
              color: #BFA16A !important;
              border-radius: 6px !important;
              font-weight: 500 !important;
              font-size: 13px !important;
              display: flex !important;
              align-items: center !important;
            }
            .booking-form-luxury .ant-select-selection-item-remove {
              color: #BFA16A !important;
            }
            .booking-form-luxury .ant-select-selection-item-remove:hover {
              color: #a88a53 !important;
            }
            .booking-form-luxury .ant-select-arrow {
              color: #BFA16A !important;
            }

            .booking-cost-divider {
              border-left: 1px solid #E8DED2;
              padding-left: 16px !important;
            }
            @media (max-width: 991px) {
              .booking-cost-divider {
                border-left: 0;
                border-top: 1px solid #E8DED2;
                padding-left: 12px !important;
                padding-top: 16px !important;
              }
            }

            /* Gold Checkbox Override - Global overrides on this page to completely erase blue */
            .ant-checkbox-inner {
              background-color: transparent !important;
              border-color: #E8DED2 !important;
            }
            .ant-checkbox-wrapper:hover .ant-checkbox-inner,
            .ant-checkbox:hover .ant-checkbox-inner {
              border-color: #BFA16A !important;
            }
            .ant-checkbox-checked .ant-checkbox-inner {
              background-color: transparent !important;
              border-color: #BFA16A !important;
            }
            .ant-checkbox-checked .ant-checkbox-inner::after {
              border-color: #BFA16A !important; /* Gold checkmark tick */
            }
            .ant-checkbox-checked::after {
              border-color: #BFA16A !important; /* Wave animation border */
            }
            .ant-checkbox-input:focus + .ant-checkbox-inner {
              border-color: #BFA16A !important;
              box-shadow: 0 0 0 2px rgba(191, 161, 106, 0.1) !important;
            }

            /* Select Dropdown Popup */
            .booking-select-dropdown {
              border-radius: 8px !important;
              border: 1px solid #E8DED2 !important;
              box-shadow: 0 8px 24px rgba(0,0,0,0.08) !important;
            }
            .booking-select-dropdown .ant-select-item {
              font-family: 'Outfit', sans-serif !important;
              font-size: 13px !important;
              padding: 10px 16px !important;
            }
            /* Avoid wrapping for items in dropdown list */
            .booking-select-dropdown .ant-select-item-option-content {
              white-space: nowrap !important;
              overflow: hidden !important;
              text-overflow: ellipsis !important;
              display: flex !important;
              align-items: center !important;
            }
            .booking-select-dropdown .ant-select-item-option-selected {
              background-color: rgba(191, 161, 106, 0.08) !important;
              color: #BFA16A !important;
              font-weight: 600 !important;
            }
            .booking-select-dropdown .ant-select-item-option-selected.ant-select-item-option-active {
              background-color: rgba(191, 161, 106, 0.12) !important;
            }
            .booking-select-dropdown .ant-select-item-option-active {
              background-color: rgba(191, 161, 106, 0.04) !important;
            }

            .cal-cell-active {
              border-color: #BFA16A !important;
              background: rgba(191, 161, 106, 0.06) !important;
              box-shadow: 0 0 0 2px rgba(191, 161, 106, 0.15) !important;
            }
            .cal-cell-range {
              border-color: #BFA16A !important;
              background: rgba(191, 161, 106, 0.03) !important;
            }
            .cal-cell-disabled {
              opacity: 0.4;
              cursor: not-allowed !important;
              background: #fafafa !important;
            }

            /* Input & TextArea */
            .home-page-container .booking-form-luxury .ant-input,
            .home-page-container .booking-form-luxury .ant-input-affix-wrapper {
              background-color: #FAFAFA !important;
              border: 1px solid #E8DED2 !important;
              color: #2F2F2F !important;
              border-radius: 8px !important;
              font-family: 'Outfit', sans-serif !important;
            }
            .home-page-container .booking-form-luxury .ant-input-affix-wrapper > input.ant-input {
              background-color: transparent !important;
              border: none !important;
              box-shadow: none !important;
            }
            .home-page-container .booking-form-luxury .ant-input:focus,
            .home-page-container .booking-form-luxury .ant-input-affix-wrapper-focused,
            .home-page-container .booking-form-luxury .ant-input:hover,
            .home-page-container .booking-form-luxury .ant-input-affix-wrapper:hover {
              border-color: #BFA16A !important;
              box-shadow: 0 0 0 2px rgba(191, 161, 106, 0.1) !important;
            }

            /* Calendar Cells */
            .cal-cell {
              padding: 8px 4px;
              min-height: 82px;
              border: 1px solid #E8DED2;
              cursor: pointer;
              position: relative;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              align-items: center;
              transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
              background: #fff;
              border-radius: 8px;
            }
            .cal-cell:hover:not(.cal-cell-disabled) {
              border-color: #BFA16A;
              background: rgba(191, 161, 106, 0.04);
              transform: translateY(-2px);
              box-shadow: 0 4px 12px rgba(191, 161, 106, 0.08);
            }
            .cal-cell-active {
              border-color: #BFA16A !important;
              background: rgba(191, 161, 106, 0.06) !important;
              box-shadow: 0 0 0 2px rgba(191, 161, 106, 0.15) !important;
            }
            .cal-cell-disabled {
              opacity: 0.4;
              cursor: not-allowed !important;
              background: #fafafa !important;
            }
            .cal-cell-day {
              font-size: 14px;
              font-weight: 500;
            }
            .cal-cell-active .cal-cell-day,
            .cal-cell-today .cal-cell-day {
              font-weight: 700;
            }
            .cal-cell-weather {
              display: flex;
              flex-direction: column;
              align-items: center;
              margin-top: 4px;
              gap: 1px;
            }
            .cal-cell-icon {
              font-size: 18px;
              line-height: 1;
            }
            .cal-cell-temp {
              font-size: 9px;
              color: #777;
              font-weight: 500;
            }
            .cal-cell-rain-dot {
              position: absolute;
              top: 4px;
              right: 4px;
              width: 7px;
              height: 7px;
              border-radius: 50%;
              background: #1890ff;
              box-shadow: 0 0 4px rgba(24,144,255,0.4);
            }
            .cal-cell-header {
              width: 100%;
              display: flex;
              flex-direction: column;
              align-items: center;
              gap: 1px;
            }
            .cal-cell-lunar {
              font-size: 9.5px;
              color: #8c8c8c;
              line-height: 1;
              font-weight: 400;
              margin-left: 2px;
            }
            .cal-cell-lunar-highlight {
              color: #bfa16a !important;
              font-weight: 700 !important;
            }
            .cal-cell-national {
              background: #fff8f8 !important;
              border-color: #ffa39e !important;
            }
            .cal-cell-national:hover {
              border-color: #cf1322 !important;
              box-shadow: 0 4px 12px rgba(207, 19, 34, 0.12) !important;
            }
            .cal-cell-studio {
              background: #faf5ff !important;
              border-color: #d3adf7 !important;
            }
            .cal-cell-studio:hover {
              border-color: #722ed1 !important;
              box-shadow: 0 4px 12px rgba(114, 46, 209, 0.12) !important;
            }
            .cal-cell-closed {
              background: #fff1f0 !important;
              border-color: #ffccc7 !important;
              cursor: not-allowed !important;
              opacity: 0.85;
            }
            .cal-cell-badge {
              font-size: 8.5px;
              padding: 1px 4px;
              border-radius: 3px;
              color: #fff;
              font-weight: 600;
              line-height: 1.2;
              margin-top: 2px;
              text-align: center;
              max-width: 95%;
              overflow: hidden;
              white-space: nowrap;
              text-overflow: ellipsis;
              box-shadow: 0 1px 3px rgba(0,0,0,0.1);
            }
            .cal-cell-schedule-badge {
              font-size: 8px;
              padding: 1px 4px;
              border-radius: 3px;
              color: #8c6d2c;
              background: #fffbe6;
              border: 1px solid #ffe58f;
              font-weight: 600;
              line-height: 1.2;
              margin-top: 2px;
              text-align: center;
              max-width: 95%;
              overflow: hidden;
              white-space: nowrap;
              text-overflow: ellipsis;
            }
            .cal-cell-schedule-busy {
              color: #ad4e00;
              background: #fff2e8;
              border-color: #ffbb96;
            }

            /* Time Slot Buttons */
            .time-slot-btn {
              height: 44px;
              font-size: 13px;
              font-weight: 400;
              background: #fff;
              border: 1px solid #E8DED2;
              color: #2F2F2F;
              cursor: pointer;
              font-family: 'Outfit', sans-serif;
              transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
              padding: 0 10px;
            }
            .time-slot-btn:hover {
              border-color: #BFA16A;
              color: #BFA16A;
              background: rgba(191, 161, 106, 0.04);
              transform: translateY(-1px);
            }
            .time-slot-active {
              background: #BFA16A !important;
              border-color: #BFA16A !important;
              color: #fff !important;
              font-weight: 600 !important;
              box-shadow: 0 4px 12px rgba(191, 161, 106, 0.2);
            }
            .time-slot-busy {
              background: #f5f5f5 !important;
              border-color: #d9d9d9 !important;
              color: #bfbfbf !important;
              cursor: not-allowed !important;
            }
            .time-slot-busy:hover {
              background: #f5f5f5 !important;
              border-color: #d9d9d9 !important;
              color: #bfbfbf !important;
              transform: none !important;
            }

            /* Loading Spinner */
            .booking-loading-spinner {
              display: inline-block;
              animation: booking-spin 1s linear infinite;
            }
            @keyframes booking-spin {
              from { transform: rotate(0deg); }
              to { transform: rotate(360deg); }
            }

            /* Responsive */
            @media (max-width: 768px) {
              .cal-cell {
                min-height: 68px;
                padding: 6px 2px;
              }
              .cal-cell-icon {
                font-size: 14px;
              }
              .cal-cell-temp {
                font-size: 8px;
              }
            }

            /* Ultimate checked checkbox override to force gold tick on transparent background */
            html body .ant-checkbox-checked .ant-checkbox-inner,
            html body .ant-checkbox-checked.ant-checkbox-inner,
            html body .gold-checkbox .ant-checkbox-inner,
            html body .ant-checkbox-wrapper-checked .ant-checkbox-inner {
              background-color: transparent !important;
              border-color: #BFA16A !important;
            }
            html body .ant-checkbox-checked .ant-checkbox-inner::after,
            html body .gold-checkbox .ant-checkbox-inner::after,
            html body .ant-checkbox-wrapper-checked .ant-checkbox-inner::after {
              border-color: #BFA16A !important;
            }
          `}</style>
        </div>
      )}
    </>
  );
};

export default Booking;
