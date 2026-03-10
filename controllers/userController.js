const pool = require('../config/database');
const twilio = require('twilio');
const jwt = require('jsonwebtoken');

const twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

const generateTokens = (user) => {
    const payload = { userId: user.id, phone_number: user.phone_number };
    const accessToken = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '1h' });
    const refreshToken = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '7d' });
    return { accessToken, refreshToken };
};

const logTransaction = async (phone_number, status, ip) => {
    try {
        await pool.query(
            'INSERT INTO login_transactions (phone_number, status, ip) VALUES ($1, $2, $3)',
            [phone_number, status, ip]
        );
    } catch (err) {
        console.error('Failed to log transaction', err);
    }
};

exports.sendOtp = async (req, res) => {
    try {
        const { phone_number } = req.body;

        // 1. Validate 10-digit Indian number
        const phoneRegex = /^[6-9]\d{9}$/;
        if (!phoneRegex.test(phone_number)) {
            return res.status(400).json({ status: 'error', message: 'Invalid Indian phone number' });
        }

        const userResult = await pool.query('SELECT id FROM users WHERE phone_number = $1', [phone_number]);
        const user_type = userResult.rows.length > 0 ? 'Existing User' : 'New User';

        // 2. Rate Limit: Max 3 OTP requests per hour (DB check 30 secs in original logic?)
        // The original logic checked past 30 seconds for sendOtp.
        const oneHourAgo = new Date(Date.now() - 30 * 1000);
        const recentRequestsResult = await pool.query(
            'SELECT COUNT(*) FROM otps WHERE phone_number = $1 AND "createdAt" >= $2',
            [phone_number, oneHourAgo]
        );
        const recentRequests = parseInt(recentRequestsResult.rows[0].count, 10);

        if (recentRequests >= 3) {
            await logTransaction(phone_number, 'rate_limited', req.ip || req.connection.remoteAddress);
            return res.status(429).json({ status: 'error', message: 'Rate limit exceeded. Try again after an hour.' });
        }

        // 3. Generate 6-digit OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

        // Save OTP to DB
        await pool.query(
            'INSERT INTO otps (phone_number, otp_code, expires_at) VALUES ($1, $2, $3)',
            [phone_number, otpCode, expiresAt]
        );

        // 4. Send via Twilio with fallback
        try {
            if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
                await twilioClient.messages.create({
                    body: `Your Goapp login OTP is ${otpCode}. It is valid for 5 minutes.`,
                    from: process.env.TWILIO_PHONE_NUMBER,
                    to: `+91${phone_number}`
                });
            } else {
                console.log(`[DEBUG] Twilio credentials missing. Skipped sending OTP.`);
                console.log(`[DEBUG] Generated OTP for ${phone_number}:`, otpCode);
            }
        } catch (twilioError) {
            console.log(`[DEBUG fallback] Twilio Failed: ${twilioError.message}`);
            console.log(`[DEBUG fallback] Generated OTP for ${phone_number}:`, otpCode);
        }

        res.status(200).json({ status: 'success', message: 'OTP sent successfully', user_type });

    } catch (error) {
        console.error('Send OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

exports.verifyOtp = async (req, res) => {
    try {
        const { phone_number, otp_code } = req.body;

        // Find the latest active OTP
        const latestOtpResult = await pool.query(
            'SELECT * FROM otps WHERE phone_number = $1 ORDER BY "createdAt" DESC LIMIT 1',
            [phone_number]
        );

        if (latestOtpResult.rows.length === 0) {
            await logTransaction(phone_number, 'failed', req.ip || req.connection.remoteAddress);
            return res.status(400).json({ status: 'error', message: 'No OTP found' });
        }

        const latestOtp = latestOtpResult.rows[0];

        if (latestOtp.verification_attempts >= 3) {
            await logTransaction(phone_number, 'failed', req.ip || req.connection.remoteAddress);
            return res.status(400).json({ status: 'error', message: 'Maximum attempts reached' });
        }

        // Expiation check
        const isExpired = new Date() > new Date(latestOtp.expires_at);
        if (isExpired) {
            await logTransaction(phone_number, 'failed', req.ip || req.connection.remoteAddress);
            return res.status(400).json({ status: 'error', message: 'OTP has expired' });
        }

        if (latestOtp.otp_code !== otp_code) {
            await pool.query(
                'UPDATE otps SET verification_attempts = verification_attempts + 1 WHERE id = $1',
                [latestOtp.id]
            );
            await logTransaction(phone_number, 'failed', req.ip || req.connection.remoteAddress);
            return res.status(400).json({ status: 'error', message: 'Invalid OTP' });
        }

        // OTP matched successfully. Determine User
        let userResult = await pool.query('SELECT * FROM users WHERE phone_number = $1', [phone_number]);
        let user;
        let created = false;

        if (userResult.rows.length === 0) {
            // Create user
            const insertResult = await pool.query(
                'INSERT INTO users (phone_number) VALUES ($1) RETURNING *',
                [phone_number]
            );
            user = insertResult.rows[0];
            created = true;
        } else {
            user = userResult.rows[0];
        }

        const user_type = created ? 'New User' : 'Existing User';
        const tokens = generateTokens(user);

        await logTransaction(phone_number, 'success', req.ip || req.connection.remoteAddress);

        return res.status(200).json({
            status: 'success',
            message: created ? 'User created and logged in' : 'Login successful',
            user_type,
            data: {
                user: { id: user.id, phone_number: user.phone_number },
                tokens
            }
        });

    } catch (error) {
        console.error('Verify OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};

exports.resendOtp = async (req, res) => {
    try {
        const { phone_number } = req.body;

        // 1. Validate 10-digit Indian number
        const phoneRegex = /^[6-9]\d{9}$/;
        if (!phoneRegex.test(phone_number)) {
            return res.status(400).json({ status: 'error', message: 'Invalid Indian phone number' });
        }

        const userResult = await pool.query('SELECT id FROM users WHERE phone_number = $1', [phone_number]);
        const user_type = userResult.rows.length > 0 ? 'Existing User' : 'New User';

        // 2. Rate Limit: Max 3 OTP requests per hour (DB check)
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        const recentRequestsResult = await pool.query(
            'SELECT COUNT(*) FROM otps WHERE phone_number = $1 AND "createdAt" >= $2',
            [phone_number, oneHourAgo]
        );
        const recentRequests = parseInt(recentRequestsResult.rows[0].count, 10);

        if (recentRequests >= 3) {
            await logTransaction(phone_number, 'rate_limited', req.ip || req.connection.remoteAddress);
            return res.status(429).json({ status: 'error', message: 'Rate limit exceeded. Try again after an hour.' });
        }

        // 3. Generate 6-digit OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

        // Save OTP to DB
        await pool.query(
            'INSERT INTO otps (phone_number, otp_code, expires_at) VALUES ($1, $2, $3)',
            [phone_number, otpCode, expiresAt]
        );

        // Log transaction
        await logTransaction(phone_number, 'success', req.ip || req.connection.remoteAddress);

        // 4. Send via Twilio with fallback
        try {
            if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
                await twilioClient.messages.create({
                    body: `Your Goapp login OTP is ${otpCode}. It is valid for 5 minutes.`,
                    from: process.env.TWILIO_PHONE_NUMBER,
                    to: `+91${phone_number}`
                });
            } else {
                console.log(`[DEBUG] Twilio credentials missing. Skipped sending OTP.`);
                console.log(`[DEBUG] Generated OTP for ${phone_number}:`, otpCode);
            }
        } catch (twilioError) {
            console.log(`[DEBUG fallback] Twilio Failed: ${twilioError.message}`);
            console.log(`[DEBUG fallback] Generated OTP for ${phone_number}:`, otpCode);
        }

        res.status(200).json({ status: 'success', message: 'OTP resent successfully', user_type });

    } catch (error) {
        console.error('Resend OTP Error:', error);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
};
