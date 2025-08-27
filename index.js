require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require('firebase-admin');
const Stripe = require('stripe');

// Initialize Firebase Admin
if (admin.apps.length === 0) {
  const serviceAccount = require('./firebase-admins.json');
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Database Connection Manager
let client;
let db;
const collections = {};

async function connectDB() {
  if (db) return { client, db, collections };

  const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6xltt5x.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
  
  client = new MongoClient(uri, {
    serverApi: {
      version: ServerApiVersion.v1,
      strict: true,
      deprecationErrors: true,
    },
    connectTimeoutMS: 5000,
    socketTimeoutMS: 30000,
    maxPoolSize: 10
  });

  try {
    await client.connect();
    db = client.db('UnitAppDB');
    
    collections.users = db.collection('Users');
    collections.apartments = db.collection('Apartments');
    collections.agreements = db.collection('Agreements');
    collections.announcements = db.collection('Announcements');
    collections.coupons = db.collection('Coupons');
    collections.payments = db.collection('Payments');
    
    return { client, db, collections };
  } catch (error) {
    console.error('MongoDB connection error:', error);
    throw error;
  }
}

// Authentication Middleware
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = { uid: decoded.uid, email: decoded.email };
    next();
  } catch (err) {
    console.error('Token verification error:', err);
    return res.status(401).json({ message: 'Invalid token' });
  }
};

// Routes

// 1. Authentication
app.post('/auth/login', async (req, res) => {
  try {
    await connectDB();
    const { token } = req.body;
    if (!token) return res.status(400).json({ message: 'Token is required' });

    const decoded = await admin.auth().verifyIdToken(token);
    const { uid, email, name = '', picture = '' } = decoded;
    const role = email === 'admin@gmail.com' ? 'admin' : 'user';

    await collections.users.updateOne(
      { _id: uid },
      {
        $setOnInsert: { _id: uid, email, name, role, createdAt: new Date() },
        $set: { photoURL: picture, lastLogin: new Date() },
      },
      { upsert: true }
    );

    const user = await collections.users.findOne({ _id: uid });
    res.json({ _id: user._id, email: user.email, role: user.role });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Login failed', error: err.message });
  }
});

// 2. Admin Endpoints
app.get('/admin/overview', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const [totalRooms, approvedAgreements, allUsers, allMembers] = await Promise.all([
      collections.apartments.countDocuments(),
      collections.agreements.countDocuments({ status: 'checked' }),
      collections.users.countDocuments(),
      collections.users.countDocuments({ role: 'member' }),
    ]);

    const unavailableRooms = approvedAgreements;
    const availableRooms = totalRooms - unavailableRooms;
    const availablePercentage = totalRooms > 0 ? (availableRooms / totalRooms) * 100 : 0;
    const unavailablePercentage = totalRooms > 0 ? (unavailableRooms / totalRooms) * 100 : 0;

    res.json({
      name: adminUser.name,
      email: adminUser.email,
      photoURL: adminUser.photoURL,
      totalRooms,
      availablePercentage: parseFloat(availablePercentage.toFixed(2)),
      unavailablePercentage: parseFloat(unavailablePercentage.toFixed(2)),
      totalUsers: allUsers,
      totalMembers: allMembers,
    });
  } catch (err) {
    console.error('Admin overview error:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
});

app.get('/admin/members', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const members = await collections.users.find({ role: 'member' }).toArray();
    res.json(members);
  } catch (err) {
    console.error('Get members error:', err);
    res.status(500).json({ message: 'Failed to get members' });
  }
});

app.patch('/admin/members/:id', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const { id } = req.params;
    await collections.users.updateOne({ _id: id }, { $set: { role: 'user' } });
    res.json({ message: 'Member demoted to user' });
  } catch (err) {
    console.error('Demote member error:', err);
    res.status(500).json({ message: 'Failed to demote member' });
  }
});

// 3. Announcements
app.get('/announcements', async (req, res) => {
  try {
    await connectDB();
    const announcements = await collections.announcements
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json(announcements);
  } catch (err) {
    console.error('Get announcements error:', err);
    res.status(500).json({ message: 'Failed to get announcements' });
  }
});

app.post('/announcements', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const { title, content } = req.body;
    if (!title || !content) {
      return res.status(400).json({ message: 'Title and content required' });
    }

    await collections.announcements.insertOne({
      title,
      content,
      createdAt: new Date(),
      author: adminUser.email,
    });

    res.json({ message: 'Announcement created' });
  } catch (err) {
    console.error('Create announcement error:', err);
    res.status(500).json({ message: 'Failed to create announcement' });
  }
});

// 4. Apartments
app.get('/apartments', async (req, res) => {
  try {
    await connectDB();
    const { min = 0, max = 1e9 } = req.query;
    const apartments = await collections.apartments
      .find({ rent: { $gte: Number(min), $lte: Number(max) } })
      .sort({ _id: 1 })
      .toArray();
    res.json(apartments);
  } catch (err) {
    console.error('Get apartments error:', err);
    res.status(500).json({ message: 'Failed to get apartments' });
  }
});

// 5. Agreements
app.get('/agreements', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const { status } = req.query;
    const query = status ? { status } : {};
    const agreements = await collections.agreements.find(query).toArray();
    res.json(agreements);
  } catch (err) {
    console.error('Get agreements error:', err);
    res.status(500).json({ message: 'Failed to get agreements' });
  }
});

app.patch('/agreements/:id', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const { id } = req.params;
    const { status, promote } = req.body;

    await collections.agreements.updateOne(
      { _id: new ObjectId(id) },
      { $set: { status } }
    );

    if (promote) {
      const agreement = await collections.agreements.findOne({ _id: new ObjectId(id) });
      if (agreement?.userEmail) {
        await collections.users.updateOne(
          { email: agreement.userEmail },
          { $set: { role: 'member' } }
        );
      }
    }

    res.json({ message: 'Agreement updated' });
  } catch (err) {
    console.error('Update agreement error:', err);
    res.status(500).json({ message: 'Failed to update agreement' });
  }
});

app.post('/agreements', async (req, res) => {
  try {
    await connectDB();
    const { aptId, userName, userEmail } = req.body;
    const apartment = await collections.apartments.findOne({ _id: new ObjectId(aptId) });
    if (!apartment) {
      return res.status(404).json({ message: 'Apartment not found' });
    }

    const existing = await collections.agreements.findOne({
      aptId: apartment._id,
      userEmail
    });
    if (existing) {
      return res.status(400).json({ message: 'Already applied' });
    }

    await collections.agreements.insertOne({
      aptId: apartment._id,
      userName,
      userEmail,
      floor: apartment.floor,
      block: apartment.block,
      apartmentNo: apartment.apartmentNo,
      rent: apartment.rent,
      status: 'pending',
      createdAt: new Date(),
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Create agreement error:', err);
    res.status(500).json({ message: 'Failed to create agreement' });
  }
});

// 6. Coupons
app.get('/coupons', async (req, res) => {
  try {
    await connectDB();
    const coupons = await collections.coupons
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json(coupons);
  } catch (err) {
    console.error('Get coupons error:', err);
    res.status(500).json({ message: 'Failed to get coupons' });
  }
});

app.post('/coupons', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const adminUser = await collections.users.findOne({ _id: req.user.uid });
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const { code, discount, description } = req.body;
    await collections.coupons.insertOne({
      code,
      discount,
      description,
      createdAt: new Date()
    });
    res.json({ message: 'Coupon created' });
  } catch (err) {
    console.error('Create coupon error:', err);
    res.status(500).json({ message: 'Failed to create coupon' });
  }
});

// PATCH /coupons/:id/toggle
app.patch("/coupons/:id/toggle", verifyToken, async (req, res) => {
  try {
    await connectDB();
    const { id } = req.params;
    const coupon = await collections.coupons.findOne({ _id: new ObjectId(id) });

    if (!coupon) return res.status(404).json({ message: "Coupon not found" });

    const updated = await collections.coupons.updateOne(
      { _id: new ObjectId(id) },
      { $set: { available: !coupon.available } }
    );

    res.json({ message: "Availability toggled", updated });
  } catch (err) {
    res.status(500).json({ message: "Toggle failed", error: err.message });
  }
});

app.post('/member/apply-coupon', async (req, res) => {
  try {
    await connectDB();
    const { code, originalRent } = req.body;
    const coupon = await collections.coupons.findOne({ code });
    if (!coupon) {
      return res.status(404).json({ message: 'Invalid coupon' });
    }

    const discountAmount = (Number(coupon.discount) / 100) * Number(originalRent);
    const newRent = Number(originalRent) - discountAmount;

    res.json({
      valid: true,
      discount: coupon.discount,
      finalRent: newRent,
    });
  } catch (err) {
    console.error('Apply coupon error:', err);
    res.status(500).json({ message: 'Failed to apply coupon' });
  }
});
// GET /member/agreements
app.get('/member/agreements', verifyToken, async (req, res) => {
  try {
    await connectDB();

    // Get user info from token
    const user = await collections.users.findOne({ _id: req.user.uid });
    if (!user || (user.role !== 'member' && user.role !== 'user')) {
      return res.status(403).json({ message: 'Forbidden: not a member' });
    }

    // Fetch agreements belonging to this user's email
    const agreements = await collections.agreements
      .find({ userEmail: user.email })
      .toArray();

    res.json(agreements);
  } catch (err) {
    console.error('Get member agreements error:', err);
    res.status(500).json({ message: 'Failed to get member agreements' });
  }
});

// 7. Member Endpoints
app.get('/member/profile', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const user = await collections.users.findOne({ _id: req.user.uid });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const agreement = await collections.agreements.findOne({
      userEmail: user.email,
      status: 'checked'
    });
    if (!agreement) {
      return res.status(404).json({ message: 'No approved agreement found' });
    }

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
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ message: 'Failed to get profile' });
  }
});

app.post('/member/payments', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const { month, rent, couponCode, discountApplied } = req.body;
    if (!month || !rent) {
      return res.status(400).json({ message: 'Month and rent required' });
    }

    await collections.payments.insertOne({
      userId: req.user.uid,
      userEmail: req.user.email,
      month,
      rent,
      couponCode: couponCode || null,
      discountApplied: discountApplied || 0,
      paidAt: new Date(),
    });

    res.json({ message: 'Payment recorded' });
  } catch (err) {
    console.error('Record payment error:', err);
    res.status(500).json({ message: 'Failed to record payment' });
  }
});

app.get('/member/payments', verifyToken, async (req, res) => {
  try {
    await connectDB();
    const payments = await collections.payments
      .find({ userId: req.user.uid })
      .sort({ paidAt: -1 })
      .toArray();
    res.json(payments);
  } catch (err) {
    console.error('Get payments error:', err);
    res.status(500).json({ message: 'Failed to get payments' });
  }
});

// 8. Stripe Integration
app.post('/create-payment-intent', verifyToken, async (req, res) => {
  try {
    const { rent } = req.body;
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(rent * 100),
      currency: 'inr',
      payment_method_types: ['card'],
    });
    res.send({ clientSecret: paymentIntent.client_secret });
  } catch (err) {
    console.error('Create payment intent error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Health Check
app.get('/', (req, res) => res.send('Unité API running'));

// Error Handling Middleware
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
});

// Vercel Serverless Function Handler
module.exports = async (req, res) => {
  try {
    await connectDB();
    app(req, res);
  } catch (error) {
    console.error('Server initialization error:', error);
    res.status(500).json({ error: 'Failed to initialize server' });
  }
};




