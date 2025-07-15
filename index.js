require("dotenv").config();

const express = require("express");
const cors    = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const admin   = require("firebase-admin");            // 🔹 ADDED

const app  = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// MongoDB connection
const uri    = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const client = new MongoClient(uri, {
  serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true },
});

async function run() {
  await client.connect();
  const db             = client.db("UnitAppDB");
  const apartmentsCol  = db.collection("Apartments");
  const agreementsCol  = db.collection("Agreements");
  const usersCol       = db.collection("Users");      // 🔹 ADDED

  /* ---------- Firebase Admin init ---------- */      // 🔹 ADDED
  admin.initializeApp({
    credential: admin.credential.cert(require("./firebase-admins.json")),
  });

  /* ---------- Verify token helper ---------- */      // 🔹 ADDED
  async function verifyToken(req, res, next) {
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) return res.status(401).json({ message: "Unauthorized" });
    try {
      const decoded  = await admin.auth().verifyIdToken(token);
      const userDoc  = await usersCol.findOne({ _id: decoded.uid });
      req.user = userDoc;          // user.role available
      next();
    } catch {
      res.status(401).json({ message: "Unauthorized" });
    }
  }

  /* ---------- POST /auth/login (upsert user) ---------- */ // 🔹 ADDED
  app.post("/auth/login", async (req, res) => {
    try {
      const { token } = req.body;          // ID token from client
      if (!token) return res.status(400).json({ message: "token required" });

      const decoded = await admin.auth().verifyIdToken(token);
      const { uid, name, email, picture } = decoded;

      const { value: user } = await usersCol.findOneAndUpdate(
        { _id: uid },
        {
          $setOnInsert: {
            _id: uid,
            name,
            email,
            photoURL: picture,
            role: "user",          // default role
            createdAt: new Date(),
          },
          $set: { lastLogin: new Date() },
        },
        { upsert: true, returnDocument: "after" }
      );

      res.json(user);               // sends { _id, name, email, role, ... }
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "login error" });
    }
  });

  /* ---------- GET /apartments (rent filter only) ---------- */
  // Example: /apartments?min=1200&max=2000
  app.get("/apartments", async (req, res) => {
    try {
      const { min = 0, max = 1e9 } = req.query;
      const filter = { rent: { $gte: Number(min), $lte: Number(max) } };

      const apartments = await apartmentsCol
        .find(filter)
        .sort({ _id: 1 })      // stable order
        .toArray();

      res.json(apartments);    // returns full list
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  });

  /* ---------- POST /agreements ---------- */
  // Body: { aptId, userName, userEmail }
  // ... keep existing code above ...

  app.post("/agreements", async (req, res) => {
    try {
      const { aptId, userName, userEmail } = req.body;

      if (!aptId || !userName || !userEmail) {
        return res.status(400).json({ message: "aptId, userName, userEmail required" });
      }

      // Check if user already applied for this apartment
      const existing = await agreementsCol.findOne({ aptId: new ObjectId(aptId), userEmail });
      if (existing) {
        return res.status(400).json({ message: "You have already applied for this apartment." });
      }

      // Get apartment details
      const apartment = await apartmentsCol.findOne({ _id: new ObjectId(aptId) });
      if (!apartment) {
        return res.status(404).json({ message: "Apartment not found" });
      }

      // Insert agreement with full details
      await agreementsCol.insertOne({
        aptId: new ObjectId(aptId),
        userName,
        userEmail,
        floor: apartment.floor,
        block: apartment.block,
        apartmentNo: apartment.apartmentNo,
        rent: apartment.rent,
        status: "pending",
        created: new Date(),
      });

      res.json({ ok: true, message: "Agreement request submitted (pending)" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  });

  // Example route for GET /announcements
  app.get("/announcements", async (req, res) => {
    try {
      const data = await db.collection("Announcements").find().sort({ date: -1 }).toArray();
      res.json(data);
    } catch (err) {
      res.status(500).json({ message: "Failed to fetch announcements" });
    }
  });


  /* ---------- Health check ---------- */
  app.get("/", (_req, res) => res.send("Unité API running"));
}

run().catch(console.dir);

app.listen(port, () => {
  console.log(`Unité app listening on port ${port}`);
});

