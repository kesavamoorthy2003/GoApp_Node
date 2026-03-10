const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const User = sequelize.define('User', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
    },
    // Required fields for the real-time ride matching system
    role: {
        type: DataTypes.ENUM('user', 'driver'),
        defaultValue: 'user',
    },
    current_lat: {
        type: DataTypes.FLOAT,
        allowNull: true,
    },
    current_lng: {
        type: DataTypes.FLOAT,
        allowNull: true,
    },
    is_online: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
    },
    is_available: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
    },
}, {
    timestamps: true,
});

const OTP = sequelize.define('OTP', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    otp_code: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    expires_at: {
        type: DataTypes.DATE,
        allowNull: false,
    },
    verification_attempts: {
        type: DataTypes.INTEGER,
        defaultValue: 0,
    },
}, {
    timestamps: true,
});

OTP.prototype.isExpired = function () {
    const expiresAt = new Date(this.createdAt.getTime() + 30 * 1000);
    return new Date() > expiresAt;
};

const LoginTransaction = sequelize.define('LoginTransaction', {
    phone_number: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    status: {
        type: DataTypes.ENUM('success', 'failed', 'rate_limited'),
        allowNull: false,
    },
    ip: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    timestamp: {
        type: DataTypes.DATE,
        defaultValue: DataTypes.NOW,
    },
}, {
    timestamps: false,
});

const RideRequest = sequelize.define('RideRequest', {
    riderId: {
        type: DataTypes.INTEGER,
        allowNull: false,
    },
    pickup_lat: {
        type: DataTypes.FLOAT,
        allowNull: false,
    },
    pickup_lng: {
        type: DataTypes.FLOAT,
        allowNull: false,
    },
    drop_lat: {
        type: DataTypes.FLOAT,
        allowNull: false,
    },
    drop_lng: {
        type: DataTypes.FLOAT,
        allowNull: false,
    },
    status: {
        type: DataTypes.ENUM('pending', 'accepted', 'rejected'),
        defaultValue: 'pending',
    },
    assignedDriverId: {
        type: DataTypes.INTEGER,
        allowNull: true,
    },
    driver_sequence: {
        type: DataTypes.JSON, // Stores the array of nearby driver IDs
        allowNull: true,
    },
    status_logs: {
        type: DataTypes.JSON, // Logs timeouts and rejections
        defaultValue: [],
    },
}, {
    timestamps: true,
});

module.exports = {
    User,
    OTP,
    LoginTransaction,
    RideRequest,
    sequelize,
};
