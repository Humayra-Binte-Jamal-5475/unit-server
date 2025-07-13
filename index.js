const express = require('express')
const cors    = require('cors')
const app     = express();
const port    = process.env.PORT || 3000;
require('dotenv').config();

app.use(cors());
app.use(express.json());

const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true }
});

async function run() {
  try {
    const admin = require("firebase-admin");
    const serviceAccount = require("./firebase-admins.json");

    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });

    /* ▸ Connect to MongoDB & define collections */
    await client.connect();
    const db             = client.db("UnitAppDB");           // change if your DB name differs
    const apartmentsCol  = db.collection("apartments");
    const agreementsCol  = db.collection("agreements");

    /* ▸ Helper to verify Firebase token */
    async function verifyToken(req) {
      const bearer = req.headers.authorization || "";
      const token  = bearer.split(" ")[1];
      if (!token) return null;
      try {
        return await admin.auth().verifyIdToken(token);
      } catch {
        return null;
      }
    }

    // GET /apartments
    app.get("/apartments", async (req, res) => {
      try {
        const { page = 1, limit = 6, min = 0, max = 1e9 } = req.query;
        const filter = { rent: { $gte: Number(min), $lte: Number(max) } };

        const cursor = apartmentsCol
          .find(filter)
          .skip((page - 1) * limit)
          .limit(Number(limit))
          .sort({ _id: 1 });                    // sort by Mongo _id

        const apartments = await cursor.toArray();
        res.json(apartments);
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Server error" });
      }
    });

    // POST /agreements
    app.post("/agreements", async (req, res) => {
      try {
        const user = await verifyToken(req);
        if (!user) return res.status(401).json({ message: "Unauthorized" });

        const { aptId } = req.body;
        if (!aptId)    return res.status(400).json({ message: "aptId required" });

        const aptObjId = new ObjectId(aptId);   // convert to ObjectId

        // one agreement per user OR per apartment
        const duplicate = await agreementsCol.findOne({
          $or: [{ userId: user.uid }, { aptId: aptObjId }]
        });
        if (duplicate) return res.status(400).json({ message: "Already applied" });

        await agreementsCol.insertOne({
          userId:  user.uid,
          name:    user.name || user.displayName || "Anonymous",
          email:   user.email,
          aptId:   aptObjId,
          status:  "pending",
          createdAt: new Date(),
        });
        res.json({ ok: true });
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Server error" });
      }
    });

  } finally {
    // leave client open for app lifetime
    // await client.close();
  }
}
run().catch(console.dir);

app.get('/', (req, res) => {
  res.send('Unité App Loading!')
});

app.listen(port, () => {
  console.log(`Unité app listening on port ${port}`)
});
