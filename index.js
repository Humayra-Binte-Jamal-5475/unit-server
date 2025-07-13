const express = require('express')
const cors = require('cors')
const app = express();
const port = process.env.PORT || 3000;
require('dotenv').config();
app.use(cors());
app.use(express.json());
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});
async function run() {
  try {

    const admin = require("firebase-admin");

    const serviceAccount = require("./firebase-admins.json");

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    // GET /api/apartments


    // POST /api/agreements
    app.post("/agreements", async (req, res) => {
      try {
        const user = await verifyToken(req);
        if (!user) return res.status(401).json({ message: "Unauthorized" });

        const { aptId } = req.body;
        if (!aptId) return res.status(400).json({ message: "aptId required" });

        // one agreement per user OR per apartment
        const duplicate = await agreementsCol.findOne({
          $or: [{ userId: user.uid }, { aptId: Number(aptId) }],
        });
        if (duplicate)
          return res.status(400).json({ message: "Already applied" });

        await agreementsCol.insertOne({
          userId: user.uid,
          name: user.name || user.displayName || "Anonymous",
          email: user.email,
          aptId: Number(aptId),
          status: "pending",
          createdAt: new Date(),
        });
        res.json({ ok: true });
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Server error" });
      }
    });
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

app.get('/', (req, res) => {
  res.send('Unité App Loading!')
});

app.listen(port, () => {
  console.log(`Unité app listening on port ${port}`)
})