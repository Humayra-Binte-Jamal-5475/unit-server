require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const admin = require("firebase-admin");
const serviceAccount = require("./firebase-admins.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  const token = authHeader.split(" ")[1];
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = { uid: decoded.uid, email: decoded.email };
    next();
  } catch (err) {
    return res.status(401).json({ message: "Invalid token" });
  }
};

async function run() {
  try {
    await client.connect();
    console.log("✅ MongoDB connected");

    const db = client.db("UnitAppDB");
    const usersCol = db.collection("Users");
    const apartmentsCol = db.collection("Apartments");
    const agreementsCol = db.collection("Agreements");
    const announcementsCol = db.collection("Announcements");
    const couponsCol = db.collection("Coupons");
    const paymentsCol = db.collection("Payments");

    // ✅ Auth/Login
    app.post("/auth/login", async (req, res) => {
      try {
        const { token } = req.body;
        const decoded = await admin.auth().verifyIdToken(token);
        const { uid, email, name = "", picture = "" } = decoded;
        const role = email === "admin@gmail.com" ? "admin" : "user";

        await usersCol.updateOne(
          { _id: uid },
          {
            $setOnInsert: { _id: uid, email, name, createdAt: new Date() },
            $set: { role, photoURL: picture, lastLogin: new Date() },
          },
          { upsert: true }
        );

        const user = await usersCol.findOne({ _id: uid });
        res.json({ _id: user._id, email: user.email, role: user.role });
      } catch (err) {
        res.status(500).json({ message: "Login failed", error: err.message });
      }
    });

    // ========== Admin Routes ==========
    app.get("/admin/profile", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      if (!user || user.role !== "admin") return res.status(403).json({ message: "Forbidden" });
      res.json(user);
    });

    app.get("/admin/members", verifyToken, async (req, res) => {
      const admin = await usersCol.findOne({ _id: req.user.uid });
      if (!admin || admin.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const members = await usersCol.find({ role: "member" }).toArray();
      res.json(members);
    });

    app.patch("/admin/members/:id", verifyToken, async (req, res) => {
      const admin = await usersCol.findOne({ _id: req.user.uid });
      if (!admin || admin.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const { id } = req.params;
      await usersCol.updateOne({ _id: id }, { $set: { role: "user" } });
      res.json({ message: "Member demoted to user" });
    });

    app.get("/announcements", async (_req, res) => {
      const announcements = await announcementsCol.find().sort({ createdAt: -1 }).toArray();
      res.json(announcements);
    });

    app.post("/announcements", verifyToken, async (req, res) => {
      const admin = await usersCol.findOne({ _id: req.user.uid });
      if (!admin || admin.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const { title, content } = req.body;
      if (!title || !content) return res.status(400).json({ message: "Title and content required" });

      await announcementsCol.insertOne({
        title,
        content,
        createdAt: new Date(),
        author: admin.email,
      });
      res.json({ message: "Announcement created" });
    });

    app.get("/agreements", verifyToken, async (req, res) => {
      const { status } = req.query;
      const query = status ? { status } : {};
      const agreements = await agreementsCol.find(query).toArray();
      res.json(agreements);
    });

    app.patch("/agreements/:id", verifyToken, async (req, res) => {
      const { id } = req.params;
      const { status, promote } = req.body;

      await agreementsCol.updateOne({ _id: new ObjectId(id) }, { $set: { status } });

      if (promote) {
        const agreement = await agreementsCol.findOne({ _id: new ObjectId(id) });
        if (agreement && agreement.userEmail) {
          await usersCol.updateOne(
            { email: agreement.userEmail },
            { $set: { role: "member" } }
          );
        }
      }

      res.json({ message: "Agreement updated" });
    });

    app.get("/coupons", async (_req, res) => {
      const coupons = await couponsCol.find().sort({ createdAt: -1 }).toArray();
      res.json(coupons);
    });

    app.post("/coupons", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      if (user.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const { code, discount, description } = req.body;
      await couponsCol.insertOne({ code, discount, description, createdAt: new Date() });
      res.json({ message: "Coupon created" });
    });

    app.get("/apartments", async (req, res) => {
      const { min = 0, max = 1e9 } = req.query;
      const apartments = await apartmentsCol
        .find({ rent: { $gte: Number(min), $lte: Number(max) } })
        .sort({ _id: 1 })
        .toArray();
      res.json(apartments);
    });

    app.post("/agreements", async (req, res) => {
      const { aptId, userName, userEmail } = req.body;
      const apartment = await apartmentsCol.findOne({ _id: new ObjectId(aptId) });
      if (!apartment) return res.status(404).json({ message: "Apartment not found" });

      const existing = await agreementsCol.findOne({ aptId: apartment._id, userEmail });
      if (existing) return res.status(400).json({ message: "Already applied" });

      await agreementsCol.insertOne({
        aptId: apartment._id,
        userName,
        userEmail,
        floor: apartment.floor,
        block: apartment.block,
        apartmentNo: apartment.apartmentNo,
        rent: apartment.rent,
        status: "pending",
        createdAt: new Date(),
      });

      res.json({ ok: true });
    });

    // ========== ✅ Member Routes ==========

    // 🟢 My Profile (with agreement + apartment)
    app.get("/member/profile", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      const agreement = await agreementsCol.findOne({ userEmail: user.email, status: "approved" });

      if (!agreement) return res.status(404).json({ message: "No approved agreement found" });

      res.json({
        name: user.name,
        photoURL: user.photoURL,
        email: user.email,
        agreementDate: agreement.createdAt,
        floor: agreement.floor,
        block: agreement.block,
        apartmentNo: agreement.apartmentNo,
        rent: agreement.rent,
      });
    });

    // 🟢 Make Payment
    app.post("/member/payments", verifyToken, async (req, res) => {
      const { month, rent, couponCode, discountApplied } = req.body;

      if (!month || !rent) return res.status(400).json({ message: "Month and rent required" });

      await paymentsCol.insertOne({
        userId: req.user.uid,
        userEmail: req.user.email,
        month,
        rent,
        couponCode: couponCode || null,
        discountApplied: discountApplied || 0,
        paidAt: new Date(),
      });

      res.json({ message: "Payment recorded" });
    });

    // 🟢 Get Payment History
    app.get("/member/payments", verifyToken, async (req, res) => {
      const payments = await paymentsCol
        .find({ userId: req.user.uid })
        .sort({ paidAt: -1 })
        .toArray();
      res.json(payments);
    });

    // 🟢 Apply Coupon
    app.post("/member/apply-coupon", async (req, res) => {
      const { code, originalRent } = req.body;
      const coupon = await couponsCol.findOne({ code });

      if (!coupon) return res.status(404).json({ message: "Invalid coupon" });

      const discountAmount = (Number(coupon.discount) / 100) * Number(originalRent);
      const newRent = Number(originalRent) - discountAmount;

      res.json({
        valid: true,
        discount: coupon.discount,
        finalRent: newRent,
      });
    });

    // ✅ Health check
    app.get("/", (_req, res) => res.send("Unité API running"));
  } catch (err) {
    console.error("❌ Error:", err);
  }
}

run().catch(console.error);

app.listen(port, () => {
  console.log(`🚀 Unité app running on port ${port}`);
});

process.on("SIGINT", async () => {
  await client.close();
  console.log("🛑 MongoDB disconnected");
  process.exit(0);
});


