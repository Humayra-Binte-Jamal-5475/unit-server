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

// MongoDB setup
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// Verify Firebase token middleware
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return res.status(401).json({ message: "Unauthorized" });

  const token = authHeader.split(" ")[1];
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = decoded;
    next();
  } catch {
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

    // Login & Create/Update User
    app.post("/auth/login", async (req, res) => {
      try {
        const { token } = req.body;
        if (!token) return res.status(400).json({ message: "Token required" });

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
        return res.json({ _id: user._id, email: user.email, role: user.role });
      } catch (err) {
        console.error("❌ Login error:", err);
        return res.status(500).json({ message: "Login failed", error: err.message });
      }
    });

    // ========== Admin Routes ==========
    // ✅ Admin Profile
    app.get("/admin/profile", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      if (!user || user.role !== "admin") return res.status(403).json({ message: "Forbidden" });
      res.json(user);
    });

    // ✅ Manage Members
    app.get("/admin/members", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      if (user.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const members = await usersCol.find({ role: { $ne: "admin" } }).toArray();
      res.json(members);
    });

    app.patch("/admin/members/:id", verifyToken, async (req, res) => {
      const { id } = req.params;
      const update = req.body;
      await usersCol.updateOne({ _id: id }, { $set: update });
      res.json({ message: "Member updated" });
    });

    // ✅ Announcements
    app.post("/announcements", verifyToken, async (req, res) => {
      const user = await usersCol.findOne({ _id: req.user.uid });
      if (user.role !== "admin") return res.status(403).json({ message: "Forbidden" });

      const { title, content } = req.body;
      await announcementsCol.insertOne({
        title,
        content,
        createdAt: new Date(),
        author: user.email,
      });

      res.json({ message: "Announcement created" });
    });

    app.get("/announcements", async (_req, res) => {
      const announcements = await announcementsCol.find().sort({ createdAt: -1 }).toArray();
      res.json(announcements);
    });

    // ✅ Agreement Requests
    app.get("/agreements", verifyToken, async (req, res) => {
      const { status } = req.query;
      const query = status ? { status } : {};
      const agreements = await agreementsCol.find(query).toArray();
      res.json(agreements);
    });

    app.patch("/agreements/:id", verifyToken, async (req, res) => {
      const { id } = req.params;
      const { status, promote } = req.body;

      // Update agreement status to 'checked'
      const result = await agreementsCol.updateOne(
        { _id: new ObjectId(id) },
        { $set: { status } }
      );

      // If promote is true, update user role to 'member'
      if (promote) {
        // Get the agreement first to find the user email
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


    // ✅ Coupons
    app.get("/coupons", verifyToken, async (_req, res) => {
      const coupons = await couponsCol.find().toArray();
      res.json(coupons);
    });

    app.post("/coupons", verifyToken, async (req, res) => {
      const { code, discount } = req.body;
      await couponsCol.insertOne({ code, discount, createdAt: new Date() });
      res.json({ message: "Coupon added" });
    });

    app.delete("/coupons/:id", verifyToken, async (req, res) => {
      const { id } = req.params;
      await couponsCol.deleteOne({ _id: new ObjectId(id) });
      res.json({ message: "Coupon deleted" });
    });

    // ✅ GET apartments
    app.get("/apartments", async (req, res) => {
      try {
        const { min = 0, max = 1e9 } = req.query;
        const apartments = await apartmentsCol
          .find({ rent: { $gte: Number(min), $lte: Number(max) } })
          .sort({ _id: 1 })
          .toArray();
        res.json(apartments);
      } catch (err) {
        res.status(500).json({ message: "Server error" });
      }
    });

    // ✅ POST agreement request
    app.post("/agreements", async (req, res) => {
      try {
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
      } catch (err) {
        res.status(500).json({ message: "Server error" });
      }
    });

    // ✅ Health check
    app.get("/", (_req, res) => res.send("Unité API running"));
  } catch (err) {
    console.error("❌ Error:", err);
  }
}

run().catch(console.error);

// 🔌 Start server
app.listen(port, () => {
  console.log(`🚀 Unité app running on port ${port}`);
});

// Graceful shutdown
process.on("SIGINT", async () => {
  await client.close();
  console.log("🛑 MongoDB disconnected");
  process.exit(0);
});

