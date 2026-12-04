const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { verifyToken, optionalAuth, verifyAdmin } = require("../middleware/authMiddleware");

const TEST_SECRET = "caohien-unit-test-secret-key";

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

const createMockReq = (authHeader = null) => ({
  header(name) {
    return name.toLowerCase() === "authorization" ? authHeader : undefined;
  },
});

test("verifyToken: từ chối khi thiếu token hoặc sai định dạng Bearer (401)", () => {
  process.env.JWT_SECRET = TEST_SECRET;

  const resMissing = createMockRes();
  let nextCalled = false;
  verifyToken(createMockReq(null), resMissing, () => { nextCalled = true; });
  assert.equal(resMissing.statusCode, 401);
  assert.equal(nextCalled, false);

  const resMalformed = createMockRes();
  verifyToken(createMockReq("Token abc123"), resMalformed, () => { nextCalled = true; });
  assert.equal(resMalformed.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("verifyToken: từ chối token sai chữ ký hoặc hết hạn (401)", () => {
  process.env.JWT_SECRET = TEST_SECRET;
  const badToken = jwt.sign({ id: "u1", role: "CUSTOMER" }, "wrong-secret");
  const res = createMockRes();
  let nextCalled = false;
  verifyToken(createMockReq(`Bearer ${badToken}`), res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("verifyToken: chấp nhận JWT hợp lệ và gắn req.user", () => {
  process.env.JWT_SECRET = TEST_SECRET;
  const token = jwt.sign({ id: "user-123", role: "CUSTOMER" }, TEST_SECRET, { expiresIn: "1h" });
  const req = createMockReq(`Bearer ${token}`);
  const res = createMockRes();
  let nextCalled = false;

  verifyToken(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.user.id, "user-123");
  assert.equal(req.user.role, "CUSTOMER");
});

test("optionalAuth: cho qua khách vãng lai không có token, nhưng chặn token sai", () => {
  process.env.JWT_SECRET = TEST_SECRET;

  const guestReq = createMockReq(null);
  const guestRes = createMockRes();
  let guestNext = false;
  optionalAuth(guestReq, guestRes, () => { guestNext = true; });
  assert.equal(guestNext, true);
  assert.equal(guestReq.user, undefined);

  const badReq = createMockReq("Bearer invalid.jwt.token");
  const badRes = createMockRes();
  let badNext = false;
  optionalAuth(badReq, badRes, () => { badNext = true; });
  assert.equal(badNext, false);
  assert.equal(badRes.statusCode, 401);
});

test("verifyAdmin: từ chối khi thiếu token và cho phép Super Admin bypass", async () => {
  process.env.JWT_SECRET = TEST_SECRET;

  const resNoToken = createMockRes();
  let nextCalled = false;
  await verifyAdmin(createMockReq(null), resNoToken, () => { nextCalled = true; });
  assert.equal(resNoToken.statusCode, 401);
  assert.equal(nextCalled, false);

  const superToken = jwt.sign(
    { email: "super@caohienstudio.local", full_name: "Super Admin", isSuperAdmin: true },
    TEST_SECRET,
    { expiresIn: "1h" },
  );
  const superReq = createMockReq(`Bearer ${superToken}`);
  const superRes = createMockRes();
  let superNext = false;
  await verifyAdmin(superReq, superRes, () => { superNext = true; });
  assert.equal(superNext, true);
  assert.equal(superReq.user.id, "super-admin");
  assert.equal(superReq.user.isSuperAdmin, true);
  assert.equal(superReq.user.role, "ADMIN");
});
